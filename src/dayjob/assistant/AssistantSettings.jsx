import { ProfileSync } from '../application/ReviewSettings.jsx';
import { useDirty } from '../settings-draft.js';
import { useState } from 'react';
import { Check, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useI18n } from '../../i18n.jsx';
import { ApplySwitch } from './AssistantPane.jsx';
import { GuideHelp } from '../guide/GuideHelp.jsx';
import { Columns, Group, Row, SwitchRow } from '../settings/controls.jsx';
import { useFlashSaved } from '../settings/autosave.js';
import { ApplyingSettings } from './Runs.jsx';
import { MailboxSettings } from './MailboxSettings.jsx';
import { assistant, useAssistant } from './store.js';
import { Tip } from '../Tip.jsx';
import { Fold } from '../Fold.jsx';
import { holdReason, memorySummary } from '../fold-rules.js';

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
  useDirty(Boolean(text) || Boolean(editing && editing.text !== notes.find(note => note.id === editing.id)?.text));
  const run = async (work, after) => {
    setBusy(true);
    setError('');
    try { await work(); after?.(); } catch (failure) { setError(failure.message); } finally { setBusy(false); }
  };
  const add = event => { event.preventDefault(); void run(() => assistant.memory.add(text), () => setText('')); };
  const save = event => { event.preventDefault(); void run(() => assistant.memory.update(editing.id, editing.text), () => setEditing(null)); };
  return (
    <section className="set-sheet set-fold">
      <Fold name="assistant-memory" title={t('助手的记忆', 'What the assistant keeps in mind')} summary={memorySummary(notes.length)}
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
    </section>
  );
}

export function AssistantSettings({ focus, focusAt = 0, active, reload }) {
  const { t } = useI18n();
  const { info } = useAssistant();
  const flashSaved = useFlashSaved();
  if (!info) return null;
  return (
    <div className="set-stack" id="assistant">
      {info.browser ? (
        <Columns>
          <Group data-guide="assistant" title={t('投递', 'Applying')} tip={info.browser
        ? t('侧边栏里那台留声机，可以开在窗口右边，也可以占满整页。它能查岗位和投递、收藏、记投递、改搜索、开始抓取，改动都可以一键撤销；还能在 Dayjob 浏览器里替你投递：打开投递页、让密码保管在本机登录、填表、附上合适的简历、写求职信。密码和简历原件都不会交给模型，它只知道登录成没成、附的是哪份文件。对话默认不保存。',
          'The gramophone in the sidebar, opened at the right of the window or as a full page. It can look up jobs and applications, save jobs, record applications, change searches and start one, and every change can be undone in one click. It can also apply for you in the Dayjob browser: open the application page, have the vault sign in on this computer, fill in the form, attach the resume that fits and write the cover letter. Passwords and resume files never go to the model; it learns only whether the sign-in worked and which file was attached. Conversations are not saved unless you keep them.')
        : t('侧边栏里那台留声机，可以开在窗口右边，也可以占满整页。它能查岗位和投递、收藏、记投递、改搜索、开始抓取，改动都可以一键撤销；它碰不到密码保管。对话默认不保存。',
          'The gramophone in the sidebar, opened at the right of the window or as a full page. It can look up jobs and applications, save jobs, record applications, change searches and start one, and every change can be undone in one click. It cannot reach the password vault. Conversations are not saved unless you keep them.')}>
            <Row className="set-apply" label={t('谁按提交', 'Who submits')} tip={info.settings.apply === 'takeover'
            ? t('全权接管：助手自己点“提交”。真人验证、付款和只有你知道答案的问题，它仍然会停下来问你。这个开关也在对话框旁边。', 'Full takeover: the assistant clicks “Submit” itself. It still stops and asks at a captcha, a payment, or a question only you can answer. The same switch sits beside the chat box.')
            : t('手动确认：提交之前，对话里会出现一张卡片，按住“投递”才会发出去。这个开关也在对话框旁边。', 'Ask me first: before anything is sent, a card appears in the chat and it goes out only when you hold “Send”. The same switch sits beside the chat box.')}><ApplySwitch mode={info.settings.apply} bare /></Row>
            <SwitchRow className="accept-terms" checked={info.settings.acceptTerms !== false} label={t('自动同意必填条款', 'Accept required terms')}
              onChange={event => void Promise.resolve(assistant.saveSettings({ acceptTerms: event.target.checked })).then(ok => { if (ok !== false) flashSaved(); })}
              tip={t('隐私政策、使用条款、信息属实声明这类必须同意才能投递的内容，助手直接替你勾选或签名，并在结尾告诉你同意了什么。营销邮件等选填项不会勾。关闭后每次先问你。',
            'The assistant ticks or signs what an application requires you to agree to (privacy policy, terms, a statement that your answers are true) and says at the end what it accepted. It leaves optional boxes such as marketing mail alone. When off, it asks you each time.')} />
            <ApplyingSettings />
          </Group>
          <Group data-guide="assistant" title={t('邮箱', 'Mail')}>
            <MailboxSettings engine={info.settings.engine} active={active} />
            <SwitchRow className="mail-codes" checked={Boolean(info.settings.mailCodes)} label={t('邮箱验证码', 'Codes by mail')}
              onChange={event => void Promise.resolve(assistant.saveSettings({ mailCodes: event.target.checked })).then(ok => { if (ok !== false) flashSaved(); })}
              tip={t('开启后，按上面选的方式读取最近 15 分钟内的验证码填进网页，或打开本站的验证和重置密码链接。手动确认模式每次先询问。遇到不确定的邮件、短信或验证器验证码时请自行处理。',
            'Codes received in the last 15 minutes are read the way chosen above and typed into the page, and verification or reset links for this site are opened. Ask me first mode requests approval each time. Enter ambiguous, SMS and authenticator codes yourself.')} />
          </Group>
        </Columns>
      ) : null}
      <ProfileSync active={active} after={() => { void assistant.refresh(); void reload?.(); }} />
      <Memory notes={info.memory || []} pointed={focus === 'assistant-memory' ? focusAt || 1 : 0} />
    </div>
  );
}
