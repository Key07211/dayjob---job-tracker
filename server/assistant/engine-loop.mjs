import { AssistantError, carryOn, compactPrompt, estimateTokens, saidText, summaryOf } from './prompt.mjs';

const NO_USAGE = () => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });
// How long the API keeps a conversation in its cache after the last request. A request that comes later pays for
// the whole conversation again at the full price, so that is the moment to make the conversation smaller.
const CACHE_MS = 5 * 60 * 1000;
// How many readings of a page stay in the conversation as they were; older ones are cut to a line.
const READS_KEPT = 2;
// 看页面: of the pictures of the page, only the newest stays (cut like the readings, at the same moments).
const PICTURES_KEPT = 1;
// A picture (看页面) is counted at what browser_look makes it cost; any other block (a tool's name) at 20.
const PICTURE_TOKENS = 1500;
const sizeOf = content => (typeof content === 'string' ? estimateTokens(content)
  : (content || []).reduce((sum, block) => sum + (block?.type === 'image' ? PICTURE_TOKENS : block?.type === 'text' ? estimateTokens(block.text) : 20), 0));
// Cuts every reading of a page but the last READS_KEPT to the line that came with it. Returns the tokens saved.
function prune(session, afterCut) {
  const there = new Set(session.messages.flatMap(message => (message.role === 'user' && Array.isArray(message.content) ? message.content : []))
    .filter(block => block.type === 'tool_result').map(block => block.tool_use_id));
  session.reads = session.reads.filter(read => there.has(read.id));
  const readings = session.reads.filter(read => !read.picture);
  const pictures = session.reads.filter(read => read.picture);
  const gone = [...readings.slice(0, -READS_KEPT), ...pictures.slice(0, -PICTURES_KEPT)];
  const old = new Map(gone.map(read => [read.id, read.stale]));
  session.reads = session.reads.filter(read => !old.has(read.id));
  if (!old.size) return 0;
  let first = -1;
  let saved = 0;
  session.messages.forEach((message, index) => {
    if (message.role !== 'user' || !Array.isArray(message.content)) return;
    message.content = message.content.map(block => {
      if (block.type !== 'tool_result' || !old.has(block.tool_use_id)) return block;
      if (first < 0) first = index;
      saved += Math.max(0, sizeOf(block.content) - sizeOf(old.get(block.tool_use_id)));
      return { ...block, content: old.get(block.tool_use_id) };
    });
  });
  if (first >= 0) afterCut?.(session, first);
  session.context = Math.max(0, session.context - saved);
  return saved;
}

// Each adapter keeps the original assistant output. The loop owns user messages,
// tool dispatch, summaries, stops and accounting across requests.
export function createToolEngine({ id: provider, status, prepare, handoverLimit, maxRounds = 80, compactAt, clock = Date.now }) {
  const sessions = new Map();
  return {
    id: provider, status, handoverLimit,
    live: id => sessions.has(id),
    close(id) { sessions.delete(id); },
    closeAll() { sessions.clear(); },
    hold() {}, // No idle watchdog while a tool is running.
    async send(options) {
      const { id, text, callTool, roundLimit = maxRounds, onText = () => {}, onThinking = () => {}, onRound = () => {}, onDiscard = () => {},
        onCompacting = () => {}, onCompact = () => {}, onStep = () => {}, notes = '', compacting = false, signal,
        inbox = null, onHeard = () => {} } = options;
      signal?.throwIfAborted();
      const adapter = await prepare(options);
      const { model } = adapter;
      let session = sessions.get(id);
      if (!session || session.model !== model) {
        session = { model, messages: [], context: 0, reads: [], sentAt: 0, ...adapter.start() };
        sessions.set(id, session);
      }
      if (!compacting && session.sentAt && clock() - session.sentAt >= CACHE_MS && adapter.canPrune?.(session) !== false) {
        prune(session, adapter.afterCut);
      }
      const limit = compactAt?.(model) ?? adapter.compact;
      const line = compacting ? 0 : limit;
      const usage = NO_USAGE();
      let measured = false;
      let served = model;
      let rounds = 0;
      async function request(messages, summary = false) {
        signal?.throwIfAborted();
        session.sentAt = clock();
        const reply = await adapter.request(session, messages, summary ? null : onText, onDiscard);
        if (!reply) return null;
        served = reply.model || served;
        // discarded: what a reply that could not be used cost before this one. It is no part of the conversation.
        for (const spent of [reply.discarded, reply.usage]) {
          if (!spent) continue;
          measured = true;
          for (const [key, value] of Object.entries(spent)) usage[key] = (usage[key] || 0) + value;
        }
        if (reply.discarded) onStep({ kind: summary ? 'compact' : 'reply', model: served, usage: reply.discarded });
        onStep({ kind: summary ? 'compact' : 'reply', model: served, usage: reply.usage });
        return reply;
      }
      // Asks for a summary at the end of the conversation as it stands and puts the summary in its place. The
      // request is added to the last message when that is the user's (tool results), so nothing already sent
      // changes. A reply without a summary (the model reached for a tool instead) leaves everything as it was.
      // answering: the message being answered, when this happens in the middle of a reply.
      const squeeze = async (answering = '') => {
        onCompacting('auto');
        const ask = { type: 'text', text: compactPrompt() };
        const last = session.messages.at(-1);
        const asked = last?.role === 'user'
          ? [...session.messages.slice(0, -1), { role: 'user', content: [...(typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : last.content), ask] }]
          : [...session.messages, { role: 'user', content: [ask] }];
        const reply = await request(asked, true);
        const summary = !reply || reply.refusal || reply.cut || reply.calls.length ? '' : summaryOf(reply.text);
        if (!summary) { onThinking(); return ''; }
        const before = session.context;
        session.messages = [];
        session.reads = [];
        session.context = estimateTokens(summary);
        onCompact({ trigger: 'auto', summary, before });
        return carryOn(summary, { notes, request: answering });
      };
      // The round a reply was last compacted in: it is not tried again for a few rounds, whatever came of it.
      let squeezedAt = -Infinity;
      let base = session.messages.length;
      // The user's messages that wait, as text blocks; each is heard as it is taken.
      const said = () => {
        if (signal?.aborted || compacting) return [];
        const taken = inbox?.take() || [];
        for (const item of taken) onHeard(item.id);
        return taken.map(item => ({ type: 'text', text: saidText(item.text) }));
      };
      try {
        // A conversation that has reached the line is compacted before the new message joins it.
        const head = line && base && session.context >= line ? await squeeze() : '';
        if (head) base = 0;
        session.messages.push({ role: 'user', content: head ? `${head}\n\n${text}` : text });
        for (;;) {
          onRound();
          onThinking();
          const reply = await request(session.messages);
          const { calls, cut, usage: used } = reply;
          session.context = used ? used.inputTokens + used.cacheReadTokens + used.cacheWriteTokens + used.outputTokens : reply.estimate;
          if (reply.refusal) throw new AssistantError('refusal', reply.refusal);
          session.messages.push(reply.message);
          if (reply.pause) continue;
          if (!calls.length && !cut) {
            const more = said();
            if (more.length) {
              session.messages.push({ role: 'user', content: more });
              if (++rounds >= roundLimit) throw stepLimit();
              continue;
            }
          }
          if (!calls.length && (!cut || reply.keepPartial)) {
            return { usage: measured ? usage : null, model: served, rounds: rounds + 1, context: { tokens: session.context, limit: limit || null } };
          }
          const results = [];
          for (const call of calls) {
            if (cut || signal?.aborted) {
              results.push({ type: 'tool_result', tool_use_id: call.id, is_error: true, content: cut ? 'The reply was cut off before this call was complete; it was not run.' : 'The user stopped the reply; this was not run.' });
              continue;
            }
            if (call.invalid) {
              results.push({ type: 'tool_result', tool_use_id: call.id, is_error: true, content: 'Invalid tool arguments. Use the declared JSON schema. This call was not run.' });
              continue;
            }
            const local = adapter.local?.(session, call, results);
            if (local) { results.push(local); continue; }
            // 停止: a stop does not cut a tool short here: Dayjob gives a running tool a moment to say what it did (index.mjs runTool).
            const outcome = await callTool(call.name, call.input);
            // 看页面: a picture comes as an image block after the words.
            const content = outcome.image ? [{ type: 'text', text: outcome.content }, { type: 'image', source: { type: 'base64', media_type: outcome.image.mimeType, data: outcome.image.data } }] : outcome.content;
            results.push({ type: 'tool_result', tool_use_id: call.id, content, ...(outcome.ok ? {} : { is_error: true }) });
            if (outcome.ok && outcome.stale) session.reads.push({ id: call.id, stale: outcome.stale, ...(outcome.image ? { picture: true } : {}) });
          }
          // Whatever the user wrote meanwhile comes after the results, in the same message, never inside one of them.
          if (!cut) results.push(...said());
          if (results.length) session.messages.push({ role: 'user', content: results });
          session.context += results.reduce((sum, result) => sum + sizeOf(result.content), 0);
          if (cut) throw new AssistantError('cut-off', 'The reply was cut off.');
          if (signal?.aborted) throw signal.reason || new Error('Stopped.');
          rounds += 1;
          if (rounds >= roundLimit) throw stepLimit();
          // A reply that works through many tools can outgrow the line by itself: it is compacted between two
          // rounds and goes on from the summary, with the message it was answering.
          if (line && session.context >= line && rounds - squeezedAt >= 3) {
            squeezedAt = rounds;
            const head = await squeeze(text);
            if (head) { session.messages.push({ role: 'user', content: head }); base = 0; }
          }
        }
      } catch (error) {
        // A message that got no answer at all is taken back, so the next one does not carry it along.
        if (session.messages.length === base + 1) session.messages.length = base;
        if (!session.messages.length) sessions.delete(id);
        if (signal?.aborted) throw signal.reason || error;
        const failure = error instanceof AssistantError ? error : adapter.failure(error);
        if (failure.code === 'context-full') sessions.delete(id);
        throw failure;
      }
    },
  };
}

const stepLimit = () => new AssistantError('too-many-steps', 'That took too many steps; ask again in smaller pieces.');
export const tooLong = () => new AssistantError('context-full', 'The conversation grew too long for the model. Send the message again: the assistant will go on from a summary.');
