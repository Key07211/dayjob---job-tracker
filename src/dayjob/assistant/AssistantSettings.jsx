import { ProfileSync } from '../application/ReviewSettings.jsx';
import { useDirty } from '../settings-draft.js';
import { useState } from 'react';
import { Check, NotebookPen, Pencil, Plus, Speaker as SpeakerIcon, Trash2, X } from 'lucide-react';
import { useI18n } from '../../i18n.jsx';
import { ApplySwitch } from './AssistantPane.jsx';
import { GuideHelp } from '../guide/GuideHelp.jsx';
import { ApplyingSettings } from './Runs.jsx';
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

export function AssistantSettings({ focus, focusAt = 0, active, reload }) {
  const { t } = useI18n();
  const { info } = useAssistant();
  if (!info) return null;
  return (
    <section className="card-section" id="assistant">
      <h2 data-guide="assistant"><SpeakerIcon size={18} />{t('助手', 'Assistant')}<GuideHelp id="assistant" /></h2>
      <Tip>{info.browser
        ? t('侧边栏里那台留声机，可以开在窗口右边，也可以占满整页。它能查岗位和投递、收藏、记投递、改搜索、开始抓取，改动都可以一键撤销；还能在 Dayjob 浏览器里替你投递：打开投递页、让密码保管在本机登录、填表、附上合适的简历、写求职信。密码和简历原件都不会交给模型，它只知道登录成没成、附的是哪份文件。对话默认不保存。',
          'The gramophone in the sidebar, opened at the right of the window or as a full page. It can look up jobs and applications, save jobs, record applications, change searches and start one, and every change can be undone in one click. It can also apply for you in the Dayjob browser: open the application page, have the vault sign in on this computer, fill in the form, attach the resume that fits and write the cover letter. Passwords and resume files never go to the model; it learns only whether the sign-in worked and which file was attached. Conversations are not saved unless you keep them.')
        : t('侧边栏里那台留声机，可以开在窗口右边，也可以占满整页。它能查岗位和投递、收藏、记投递、改搜索、开始抓取，改动都可以一键撤销；它碰不到密码保管。对话默认不保存。',
          'The gramophone in the sidebar, opened at the right of the window or as a full page. It can look up jobs and applications, save jobs, record applications, change searches and start one, and every change can be undone in one click. It cannot reach the password vault. Conversations are not saved unless you keep them.')}</Tip>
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
        <div className="option-row" data-guide="assistant">
          <span>{t('邮箱验证码', 'Codes by mail')}</span>
          <label className="check-line mail-codes">
            <input type="checkbox" checked={Boolean(info.settings.mailCodes)} onChange={event => assistant.saveSettings({ mailCodes: event.target.checked })} />
            {t('替我读取验证码和验证链接', 'Fetch codes and links for me')}
          </label>
          <Tip>{t('网站把验证码发到邮箱、网页上又有填验证码的框时，Dayjob 用这台电脑上 Claude Code 里的 Gmail 连接器，找最近 15 分钟内的那封邮件，把验证码填进网页。只读，不发信、不删信、不改标签；和你对话的助手看不到验证码，也看不到邮件。手动确认时每次都会先问你。读的是 Gmail 连接器登录的那个邮箱；短信和验证器 App 的验证码仍然由你来填。开着它，网站拒绝了保存的登录、而账号确实存在时，助手还可以让网站重设密码：Dayjob 读重置邮件，自己打开里面的链接（只认这个网站自己的链接），设一个新密码并存进密码保管。网站发来的是一封要你点链接确认邮箱或激活账户的邮件时，Dayjob 读这封邮件，只在链接通向同一个网站时在新标签页打开它（跳转链接先只解析地址、不打开页面），原来的标签页保持不动；助手看不到链接。',
            'When a site sends a verification code by email and the page shows a box for it, Dayjob uses the Gmail connector of Claude Code on this computer to find that mail among the last 15 minutes and types the code into the page. It only reads: nothing is sent, deleted or labelled, and the assistant you talk to sees neither the code nor the mail. In Ask me first mode you are asked each time. The mailbox is the one the Gmail connector is signed in to; codes from a text message or an authenticator app stay with you. With this on, when a site refuses a saved sign-in of an account that is there, the assistant can also have the site reset the password: Dayjob reads the reset mail, opens its link itself (only a link of that same site), sets a new password and keeps it in the vault. When the site instead mails a link to confirm your email or activate the account, Dayjob reads that mail and opens the link in a new tab only when it leads to the same site (a tracking link is only resolved, never opened); the tab you were on stays as it is, and the assistant never sees the link.')}</Tip>
        </div>
      ) : null}
      {info.browser ? <h3 className="choice-title" data-guide="assistant">{t('投递设置', 'Application settings')}</h3> : null}
      <ApplyingSettings />
      <ProfileSync active={active} after={()=>{void assistant.refresh();void reload?.();}}/>
      <Memory notes={info.memory || []} pointed={focus === 'assistant-memory' ? focusAt || 1 : 0} />
    </section>
  );
}
