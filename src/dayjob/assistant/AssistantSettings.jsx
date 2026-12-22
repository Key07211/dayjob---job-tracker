import { useEffect, useState } from 'react';
import { Check, CheckCircle2, NotebookPen, Pencil, Plus, Speaker as SpeakerIcon, Trash2, X } from 'lucide-react';
import { useI18n } from '../../i18n.jsx';
import { Select } from '../groove/Picker.jsx';
import { ApplySwitch } from './AssistantPane.jsx';
import { GuideHelp } from '../guide/GuideHelp.jsx';
import { ApplyingSettings } from './Runs.jsx';
import { assistant, useAssistant } from './store.js';
import { Tip } from '../Tip.jsx';
import { Fold } from '../Fold.jsx';
import { holdReason, memorySummary } from '../fold-rules.js';

const ENGINES = [
  ['claude-cli', 'Claude Code', ['用这台电脑上已登录的 Claude Code，不需要 API key，用的是你订阅里的额度。', 'Uses the Claude Code signed in on this computer. No API key needed; it draws on your subscription.']],
  ['anthropic-api', 'Claude API', ['用你自己的 Anthropic API key，按量计费。key 在上面的“API key”里填。', 'Uses your own Anthropic API key, billed by use. Enter the key under API key above.']],
];
const MODEL_TAGS = { recommended: ['推荐', 'recommended'], top: ['最强', 'most capable'], fast: ['快、省', 'fast, cheap'], older: ['旧版', 'older'] };

const MEMORY_MAX = 60;
const MEMORY_TEXT = 400;

// 助手的记忆: the standing answers and preferences the assistant works from ("Protected veteran: I am not one"). The
// user adds, rewords and removes them here; the assistant adds its own when told "remember…" in the chat.
// pointed: a number that changes each time something points here, 全部记忆 in the chat (0: nothing does).
function Memory({ notes, pointed }) {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (work, after) => {
    setBusy(true);
    setError('');
    try { await work(); after?.(); } catch (failure) { setError(failure.message); } finally { setBusy(false); }
  };
  const add = event => { event.preventDefault(); void run(() => assistant.memory.add(text), () => setText('')); };
  const save = event => { event.preventDefault(); void run(() => assistant.memory.update(editing.id, editing.text), () => setEditing(null)); };
  return (
    <>
      <Fold name="assistant-memory" title={<><NotebookPen size={18} />{t('助手的记忆', 'What the assistant keeps in mind')}</>} summary={memorySummary(notes.length)}
        beside={<GuideHelp id="memory" />} headProps={{ id: 'assistant-memory', 'data-guide': 'memory' }} want={pointed} guide="memory"
        hold={holdReason({ unsaved: Boolean(editing) || Boolean(text.trim()), busy, error: Boolean(error) })}
        tip={<Tip>{t('写下每次都一样的答案和你的偏好，一条一行。助手填申请表、回答问题时会照着做，不再每次问你；在对话里说“记住……”，它也会自己记到这里。这些内容保存在这台电脑上，对话时会发给模型，所以不要写密码。',
        'Write down the answers that are the same every time and how you like things done, one to a line. The assistant follows them when it fills in applications and answers questions, without asking each time; say “remember…” in the chat and it adds a note here itself. The notes stay on this computer and go to the model with a conversation, so do not write passwords.')}</Tip>}>
      <form className="memory-add" data-guide="memory" onSubmit={add}>
        <input value={text} maxLength={MEMORY_TEXT} onChange={event => setText(event.target.value)} disabled={notes.length >= MEMORY_MAX}
          placeholder={t('例如：是否受保护退伍军人，选“不是”', 'For example: Protected veteran status: choose “I am not a protected veteran”')} aria-label={t('新的一条记忆', 'A new note')} />
        <button type="submit" className="button primary" disabled={busy || text.trim().length < 2 || notes.length >= MEMORY_MAX}><Plus size={15} />{t('记住', 'Remember')}</button>
      </form>
      {error ? <p className="notice error" onClick={() => setError('')}>{error}</p> : null}
      {notes.length ? (
        <ul className="memory-list" data-guide="memory">
          {notes.map(note => (editing?.id === note.id ? (
            <li key={note.id}>
              <form onSubmit={save}>
                <input value={editing.text} maxLength={MEMORY_TEXT} autoFocus onChange={event => setEditing({ id: note.id, text: event.target.value })}
                  onKeyDown={event => { if (event.key === 'Escape') setEditing(null); }} aria-label={t('修改这条记忆', 'Reword this note')} />
                <button type="submit" className="icon-button" title={t('保存', 'Save')} aria-label={t('保存', 'Save')} disabled={busy || editing.text.trim().length < 2}><Check size={15} /></button>
                <button type="button" className="icon-button" title={t('取消', 'Cancel')} aria-label={t('取消', 'Cancel')} onClick={() => setEditing(null)}><X size={15} /></button>
              </form>
            </li>
          ) : (
            <li key={note.id}>
              <p>{note.text}{note.by === 'assistant' ? <small>{t('助手记的', 'noted by the assistant')}</small> : null}</p>
              <button className="icon-button" title={t('修改', 'Reword')} aria-label={t('修改', 'Reword')} onClick={() => { setError(''); setEditing({ id: note.id, text: note.text }); }}><Pencil size={14} /></button>
              <button className="icon-button" title={t('删掉', 'Remove')} aria-label={t('删掉', 'Remove')} disabled={busy} onClick={() => run(() => assistant.memory.remove(note.id))}><Trash2 size={14} /></button>
            </li>
          )))}
        </ul>
      ) : <p className="hint memory-empty" data-guide="memory">{t('还没有记下任何东西。', 'Nothing is kept in mind yet.')}
        <Tip>{t('常用的几条：是否需要签证担保、是否受保护退伍军人、是否残障、性别和族裔怎么选、期望薪资怎么填、最早入职时间。',
          'The usual ones: whether you need visa sponsorship, protected veteran status, disability status, how to answer gender and ethnicity, what to put for expected salary, your earliest start date.')}</Tip></p>}
      {notes.length >= MEMORY_MAX ? <small className="hint">{t(`最多 ${MEMORY_MAX} 条，删掉一条才能再加。`, `Up to ${MEMORY_MAX} notes; remove one to add another.`)}</small> : null}
      </Fold>
    </>
  );
}

// 跑腿模型: the model the routine filling-in of a form is handed to, or off (server/assistant/helper.mjs).
const HELPER_CHOICES = [['off', '关', 'Off'], ['claude-haiku-5-5', 'Claude Haiku 5.5（默认）', 'Claude Haiku 5.5 (default)'], ['claude-sonnet-5-6', 'Claude Sonnet 5.6', 'Claude Sonnet 5.6'], ['claude-sonnet-5-5', 'Claude Sonnet 5.5', 'Claude Sonnet 5.5']];

// Settings → Assistant: which engine answers in the pane, and with which model.
export function AssistantSettings({ hasKey, focus, focusAt = 0 }) {
  const { t } = useI18n();
  const { info } = useAssistant();
  // Asked again when a key is added or removed above, so the line below is never out of date.
  useEffect(() => { void assistant.refresh(); }, [hasKey]);
  if (!info) return null;
  const { engine, models } = info.settings;
  const state = info.engines[engine];
  const defaultName = info.models.find(item => item.id === info.defaultModels[engine])?.name;
  return (
    <section className="card-section" id="assistant">
      <h2 data-guide="assistant"><SpeakerIcon size={18} />{t('助手', 'Assistant')}<GuideHelp id="assistant" /></h2>
      <Tip>{info.browser
        ? t('侧边栏里那台留声机，可以开在窗口右边，也可以占满整页。它能查岗位和投递、收藏、记投递、改搜索、开始抓取，改动都可以一键撤销；还能在 Dayjob 浏览器里替你投递：打开投递页、让密码保管在本机登录、填表、附上合适的简历、写求职信。密码和简历原件都不会交给模型，它只知道登录成没成、附的是哪份文件。对话默认不保存。',
          'The gramophone in the sidebar, opened at the right of the window or as a full page. It can look up jobs and applications, save jobs, record applications, change searches and start one, and every change can be undone in one click. It can also apply for you in the Dayjob browser: open the application page, have the vault sign in on this computer, fill in the form, attach the resume that fits and write the cover letter. Passwords and resume files never go to the model; it learns only whether the sign-in worked and which file was attached. Conversations are not saved unless you keep them.')
        : t('侧边栏里那台留声机，可以开在窗口右边，也可以占满整页。它能查岗位和投递、收藏、记投递、改搜索、开始抓取，改动都可以一键撤销；它碰不到密码保管。对话默认不保存。',
          'The gramophone in the sidebar, opened at the right of the window or as a full page. It can look up jobs and applications, save jobs, record applications, change searches and start one, and every change can be undone in one click. It cannot reach the password vault. Conversations are not saved unless you keep them.')}</Tip>
      <div className="option-row" data-guide="assistant">
        <span>{t('引擎', 'Engine')}</span>
        <div className="segmented" role="group" aria-label={t('助手引擎', 'Assistant engine')}>
          {ENGINES.map(([id, name]) => <button key={id} type="button" className={engine === id ? 'active' : ''} aria-pressed={engine === id} data-fx="lang" onClick={() => assistant.saveSettings({ engine: id })}>{name}</button>)}
        </div>
        <Tip>{t(...ENGINES.find(([id]) => id === engine)[2])}</Tip>
      </div>
      <p className={`status-line ${state.available ? 'ok' : 'off'}`} data-guide="assistant">{state.available ? <CheckCircle2 size={15} /> : null}
        {state.available ? (engine === 'claude-cli' ? t(`已找到 ${state.detail}`, `Found ${state.detail}`) : t('已有 Anthropic API key，可以用', 'An Anthropic API key is set')) : engine === 'claude-cli' ? t('没有找到 Claude Code。请先安装并登录，或在“简历与 AI”里填它的路径。', 'Claude Code was not found. Install it and sign in, or set its path under Resume & AI.')
          : t('还没有 Anthropic API key。', 'There is no Anthropic API key yet.')}</p>
      <div className="option-row" data-guide="assistant">
        <span>{t('模型', 'Model')}</span>
        <Select value={models[engine]} onChange={event => assistant.saveSettings({ models: { [engine]: event.target.value } })}>
          <option value="">{engine === 'claude-cli' ? t('跟随 Claude Code 自己的设置', 'Claude Code\'s own setting') : t(`默认（${defaultName}）`, `Default (${defaultName})`)}</option>
          {info.models.map(item => <option key={item.id} value={item.id}>{item.name}{item.tag ? ` · ${t(...MODEL_TAGS[item.tag])}` : ''}</option>)}
        </Select>
        <Tip>{t('换引擎或模型后，正在进行的对话会接着聊：Dayjob 把之前的内容交给新的引擎。', 'After a switch, the open conversation carries on: Dayjob hands what was said to the new engine.')}</Tip>
      </div>
      {info.browser ? (
        <div className="option-row" data-guide="assistant">
          <span>{t('替你投递', 'Applying for you')}</span>
          <ApplySwitch mode={info.settings.apply} bare />
          <Tip>{info.settings.apply === 'takeover'
            ? t('全权接管：助手自己点“提交”。真人验证、付款和只有你知道答案的问题，它仍然会停下来问你。这个开关也在对话框旁边。', 'Full takeover: the assistant clicks “Submit” itself. It still stops and asks at a captcha, a payment, or a question only you can answer. The same switch sits beside the chat box.')
            : t('手动确认：提交之前，对话里会出现一张卡片，按住“投递”才会发出去。这个开关也在对话框旁边。', 'Ask me first: before anything is sent, a card appears in the chat and it goes out only when you hold “Send”. The same switch sits beside the chat box.')}</Tip>
        </div>
      ) : null}
      {info.browser ? (
        <div className="option-row">
          <span>{t('邮箱验证码', 'Codes by mail')}</span>
          <label className="check-line mail-codes">
            <input type="checkbox" checked={Boolean(info.settings.mailCodes)} onChange={event => assistant.saveSettings({ mailCodes: event.target.checked })} />
            {t('替我读取验证码和验证链接', 'Fetch codes and links for me')}
          </label>
          <Tip>{t('网站把验证码发到邮箱、网页上又有填验证码的框时，Dayjob 用这台电脑上 Claude Code 里的 Gmail 连接器，找最近 15 分钟内的那封邮件，把验证码填进网页。只读，不发信、不删信、不改标签；和你对话的助手看不到验证码，也看不到邮件。手动确认时每次都会先问你。读的是 Gmail 连接器登录的那个邮箱；短信和验证器 App 的验证码仍然由你来填。开着它，网站拒绝了保存的登录、而账号确实存在时，助手还可以让网站重设密码：Dayjob 读重置邮件，自己打开里面的链接（只认这个网站自己的链接），设一个新密码并存进密码保管。网站发来的是一封要你点链接确认邮箱或激活账户的邮件时，Dayjob 读这封邮件，只在链接通向同一个网站时在新标签页打开它（跳转链接先只解析地址、不打开页面），原来的标签页保持不动；助手看不到链接。',
            'When a site sends a verification code by email and the page shows a box for it, Dayjob uses the Gmail connector of Claude Code on this computer to find that mail among the last 15 minutes and types the code into the page. It only reads: nothing is sent, deleted or labelled, and the assistant you talk to sees neither the code nor the mail. In Ask me first mode you are asked each time. The mailbox is the one the Gmail connector is signed in to; codes from a text message or an authenticator app stay with you. With this on, when a site refuses a saved sign-in of an account that is there, the assistant can also have the site reset the password: Dayjob reads the reset mail, opens its link itself (only a link of that same site), sets a new password and keeps it in the vault. When the site instead mails a link to confirm your email or activate the account, Dayjob reads that mail and opens the link in a new tab only when it leads to the same site (a tracking link is only resolved, never opened); the tab you were on stays as it is, and the assistant never sees the link.')}</Tip>
        </div>
      ) : null}
      {info.browser ? (
        <div className="option-row">
          <span>{t('跑腿模型', 'Helper model')}</span>
          <Select value={info.settings.helper || 'claude-haiku-5-5'} onChange={event => assistant.saveSettings({ helper: event.target.value })} aria-label={t('跑腿模型', 'Helper model')}>
            {HELPER_CHOICES.map(([id, zh, en]) => <option key={id} value={id}>{t(zh, en)}</option>)}
          </Select>
          <Tip>{t('填表时，助手读完页面、写好每一项填什么，常规的填写交给这个更便宜的模型去做；填完由 Dayjob 自己逐项核对，对不上的、计划里没有的、要不要提交，仍由助手和你决定。跑腿模型不能提交、不能登录、碰不到密码和文件内容。关掉就和以前一样，全由助手自己填。',
            'When a form is filled in, the assistant reads the page and writes down what each field gets, and this cheaper model does the routine filling-in; Dayjob then checks every field itself. What does not match, what the plan leaves open and whether to send stay with the assistant and you. The helper cannot send, sign in, or see passwords or files. Off: the assistant fills in everything itself, as before.')}</Tip>
        </div>
      ) : null}
      <ApplyingSettings />
      <Memory notes={info.memory || []} pointed={focus === 'assistant-memory' ? focusAt || 1 : 0} />
    </section>
  );
}
