import { useState } from 'react';
import { Check, NotebookPen, Plus, Trash2 } from 'lucide-react';
import { useI18n } from '../../i18n.jsx';
import { useDirty } from '../settings-draft.js';
import { DateField, Select } from '../groove/Picker.jsx';
import { ActionRow, ChoiceRow, Columns, Field, Group, Lamp, LinkRow, Row, SwitchRow, Value } from '../settings/controls.jsx';
import { useFlashSaved } from '../settings/autosave.js';
import { modes, useReviewMode } from './review-mode.js';
import { useControl, reasonText } from './control.js';

const scopes = [
  ['authorized', '目前有工作许可', 'Authorized to work now'],
  ['now', '现在需要担保', 'Need sponsorship now'],
  ['future', '未来需要担保', 'Need sponsorship later'],
  ['indefinite', '可以无限期工作', 'Authorized indefinitely'],
];
const choices = [
  ['', '未确认', 'Unknown'],
  ['yes', '是', 'Yes'],
  ['no', '否', 'No'],
  ['declined', '不披露', 'Declined'],
  ['notApplicable', '不适用', 'Not applicable'],
];
const blank = { country: '', authorized: '', now: '', future: '', indefinite: '' };

function Decision({ item, current, state, after, close }) {
  const { t } = useI18n();
  const [draft, set] = useState(item?.proposal || blank);
  const [revision] = useState(current.revision);
  const [replace, setReplace] = useState(false);
  const old = current.confirmed.find(row => row.scope === draft.country || row.proposal.country === draft.country);
  const edited = item?.status === 'confirmed';
  const required = old && old.id !== item?.id;
  const stale = revision !== current.revision;
  useDirty(true);
  const choose = async choice => {
    const result = await state.act({
      type: 'decision',
      choice,
      id: item?.id,
      baseRevision: revision,
      value: draft,
      replace: replace ? old?.id : undefined,
    });
    if (result) {
      close();
      after?.();
    }
  };
  if (item?.noteOnly)
    return (
      <div className="dj-review-card">
        <blockquote>{item.text}</blockquote>
        <p>
          {t(
            '这条记忆可能影响薪资或个人声明。请先核对申请资料。保留笔记不会自动改变这些答案。',
            'Review pay and declarations in your profile. Keeping the note does not authorize a new answer.'
          )}
        </p>
        <div className="dj-controls">
          <button type="button" className="button" disabled={state.working || stale} onClick={() => choose('reject')}>
            {t('已核对，保留原资料', 'Keep existing profile')}
          </button>
          <button type="button" className="link" onClick={close}>
            {t('取消', 'Cancel')}
          </button>
        </div>
      </div>
    );
  const option = (key, value) =>
    set(d => {
      const out = { ...d, [key]: value };
      if (!value && key.startsWith('valid')) delete out[key];
      return out;
    });
  return (
    <div className="dj-review-card">
      {item?.text && <blockquote>{item.text}</blockquote>}
      {item?.english && <p lang="en">{item.english}</p>}
      {old && !edited && (
        <p>
          {t('已有资料', 'On file')} · {old.english}
        </p>
      )}
      {item?.source === 'applicant' && (
        <p>
          {t(
            '旧资料未区分当前和未来，也未指定国家。请逐项确认。',
            'The old values do not distinguish country and time. Confirm each answer.'
          )}
        </p>
      )}
      <div className="dj-fact-grid">
        <label>
          {t('适用国家（两字母代码）', 'Country (two-letter code)')}
          <input
            autoComplete="off"
            value={draft.country}
            onChange={e => {
              setReplace(false);
              option(
                'country',
                e.target.value
                  .toUpperCase()
                  .replace(/[^A-Z]/g, '')
                  .slice(0, 2)
              );
            }}
            placeholder="US / CA / GB"
            disabled={edited}
          />
        </label>
        {scopes.map(([key, zh, en]) => (
          <label key={key}>
            {t(zh, en)}
            <Select aria-label={t(zh, en)} value={draft[key]} onChange={e => option(key, e.target.value)}>
              {choices.map(([val, cn, us]) => (
                <option key={val} value={val}>
                  {t(cn, us)}
                </option>
              ))}
            </Select>
          </label>
        ))}
        {['validFrom', 'validThrough'].map((key, i) => (
          <label key={key}>
            {i ? t('有效期至', 'Valid through') : t('生效日期', 'Valid from')}
            <DateField aria-label={i ? t('有效期至', 'Valid through') : t('生效日期', 'Valid from')} value={draft[key] || ''} onChange={e => option(key, e.target.value)} />
          </label>
        ))}
      </div>
      {required && (
        <label className="check-line">
          <input type="checkbox" checked={replace} onChange={e => setReplace(e.target.checked)} />
          {t('确认用以上资料替换该国家已有的答案', 'Replace the existing answers for this country')}
        </label>
      )}
      {stale ? (
        <p className="warn">{t('资料刚刚变化，请关闭并重新核对。', 'Details changed. Close and reopen to review.')}</p>
      ) : (
        <p className="hint">
          {t(
            '确认后，同一国家的自动申请将重新核对。未确认的答案保留为空。',
            'Applications for this country will be checked again. Unknowns stay blank.'
          )}
        </p>
      )}
      <div className="dj-controls">
        <button
          type="button"
          className="button primary"
          disabled={state.working || stale || draft.country.length !== 2 || (required && !replace)}
          onClick={() => choose(item && !edited ? 'accept' : 'save')}
        >
          <Check size={15} />
          {t('确认资料', 'Confirm facts')}
        </button>
        {item && (
          <button
            type="button"
            className="button"
            disabled={state.working || stale}
            onClick={() => choose(edited ? 'remove' : 'reject')}
          >
            {edited ? (
              <>
                <Trash2 size={14} />
                {t('撤回确认', 'Revoke confirmation')}
              </>
            ) : (
              t('不采用', 'Reject')
            )}
          </button>
        )}
        <button type="button" className="link" onClick={close}>
          {t('取消', 'Cancel')}
        </button>
      </div>
    </div>
  );
}

export function ProfileSync({ active = true, ...props }) {
  const state = useControl(active);
  const { t } = useI18n();
  const profile = state.data?.profile;
  if (!profile) return state.failure ? <p className="notice error" role="alert">{reasonText(state.failure, t)}</p> : null;
  return (
    <Group
      title={t('工作许可与担保', 'Work authorization and sponsorship')}
      data-profile-sync=""
      side={<Lamp on={!profile.blocked && profile.acknowledged} off={profile.blocked}>{syncState(t, profile)}</Lamp>}
      tip={t('按国家核对工作许可和担保。申请时仍会使用你的记忆，同意或签署由你本人决定。确认后，同一国家的自动申请将重新核对。',
        'Check authorization and sponsorship by country. Your notes remain available during applications. You decide on consent and signatures. After you confirm, applications for that country are checked again.')}
    >
      <ProfileFields state={state} rows {...props} />
    </Group>
  );
}
const syncState = (t, profile) => profile.blocked ? t('待确认', 'To confirm') : profile.acknowledged ? t('已同步', 'Synced') : t('桌面待刷新', 'Refresh pending');

// rows: as rows of a settings group, whose heading says the state; otherwise with its own heading (简历与资料).
export function ProfileFields({ state, after, rows = false }) {
  const { t } = useI18n();
  const [edit, setEdit] = useState(null);
  const data = state.data;
  const profile = data?.profile;
  if (!profile) return state.failure ? <p role="alert">{reasonText(state.failure, t)}</p> : null;
  const place = (label, control) => (rows ? <Row label={label}>{control}</Row> : <div className="dj-controls">{control}</div>);
  const organize = profile.pending.length > 0 && data.review.organize ? () => state.act({ type: 'organize' }) : null;
  const factState = item => item.upcoming ? t('未生效', 'Not yet in effect') : item.expired ? t('已过期', 'Expired') : item.conflict ? t('有冲突', 'Conflict') : item.status === 'confirmed' ? t('已确认', 'Confirmed')
    : item.status === 'organizing' ? t('整理中', 'Organizing') : t('待确认', 'To confirm');
  return (
    <div className={rows ? 'dj-profile set-lines' : 'dj-review'} data-profile-sync={rows ? undefined : ''}>
      {rows ? null : (
        <div className="dj-line">
          <h3>{t('工作许可与担保', 'Work authorization and sponsorship')}</h3>
          <span className="chip">{syncState(t, profile)}</span>
        </div>
      )}
      {place(t('同步方式', 'Sync'),
        <Select
          value={profile.mode}
          aria-label={t('同步方式', 'Sync mode')}
          onChange={e => state.act({ type: 'mode', mode: e.target.value })}
          disabled={state.working}
        >
          <option value="immediate">{t('保存后立即同步', 'Sync on save')}</option>
          <option value="batch">{t('集中确认', 'Review together')}</option>
          <option value="manual">{t('仅手动同步', 'Manual sync')}</option>
        </Select>)}
      {!!profile.unverified.length && (
        <div className={rows ? 'set-inset' : 'dj-review-card'}>
          <p>
            {t(
              '以下资料已变化。确认后可用于核对答案。',
              'Confirm changes to use these details for review.'
            )}
          </p>
          <p>
            {profile.unverified
              .map(
                key =>
                  ({
                    salary: t('薪资', 'Salary'),
                    startDate: t('入职日期', 'Start date'),
                    willingToRelocate: t('搬迁', 'Relocation'),
                    education: t('教育', 'Education'),
                    experience: t('经历', 'Experience'),
                    coverLetter: t('求职信', 'Letter'),
                    yearsExperience: t('年限', 'Years of experience'),
                  })[key]
              )
              .join(' · ')}
          </p>
          <button type="button" className="button" onClick={() => state.act({ type: 'confirm-profile' })}>
            {t('已核对申请资料', 'I reviewed my profile')}
          </button>
        </div>
      )}
      {[...profile.pending, ...profile.confirmed].map(item => rows
        ? <LinkRow key={item.id} label={item.proposal.country || t('范围未定', 'No scope')} sub={item.text || item.english} value={factState(item)} onClick={() => setEdit(item)} />
        : (
          <button type="button" key={item.id} className="dj-fact-row" onClick={() => setEdit(item)}>
            <strong>{item.proposal.country || t('范围未定', 'No scope')} · {factState(item)}</strong>
            <span>{item.text || item.english}</span>
          </button>
        ))}
      {edit && (
        <Decision
          key={edit.id || 'new'}
          item={edit.id ? edit : null}
          state={state}
          current={profile}
          after={after}
          close={() => setEdit(null)}
        />
      )}
      {rows ? <>
        <ActionRow icon={Plus} onClick={() => setEdit({})}>{t('新增国家', 'Add country')}</ActionRow>
        {organize ? <ActionRow icon={NotebookPen} onClick={organize} disabled={state.working}>{t('整理待确认记忆', 'Organize pending notes')}</ActionRow> : null}
      </> : (
        <div className="dj-controls">
          <button className="button" type="button" onClick={() => setEdit({})}>{t('新增国家', 'Add country')}</button>
          {organize ? <button type="button" className="button" onClick={organize} disabled={state.working}>{t('整理待确认记忆', 'Organize pending notes')}</button> : null}
        </div>
      )}
      {state.failure && (
        <p className={rows ? 'notice error' : 'warn'} role="alert">
          {reasonText(state.failure, t)}
        </p>
      )}
    </div>
  );
}

// 审核模式: how an answer is checked before it goes into a form, with which model, and what that takes.
export function ReviewSettings({ active = false, control }) {
  const { t } = useI18n();
  const own = useControl(active && !control);
  const state = control || own;
  const flashSaved = useFlashSaved();
  const [typed, setTyped] = useState({});
  const view = useReviewMode(state, active, t);
  if (!view) return null;
  const { copy, rows, policy, summary, services, models, working, custom } = view;
  const patch = change => void Promise.resolve(view.patch(change)).then(result => { if (result) flashSaved(); });
  const limits = { limit: 25, daily: 500 };
  const amount = key => typed[key] ?? String(policy[key]);
  const send = key => {
    const value = Number(amount(key));
    setTyped(now => ({ ...now, [key]: undefined }));
    if (amount(key).trim() && value >= 0.01 && value <= limits[key] && value !== policy[key]) patch({ [key]: Math.round(value * 100) / 100 });
  };
  return <>
    <Columns>
      <Group title={copy.title} tip={copy.fallback} role="radiogroup" aria-label={copy.title} className="dj-mode">
        {modes.map(mode => (
          <ChoiceRow key={mode} className="dj-mode-row" name="review-mode" value={mode} checked={policy.mode === mode} disabled={working} onChange={() => patch({ mode })}
            label={rows[mode][0]} tag={mode === 'smart' ? copy.recommended : null} sub={rows[mode][1]} note={rows[mode][2]} />
        ))}
      </Group>
      {policy.mode === 'independent' ? (
        <Group className="dj-reviewer" title={copy.model} tip={copy.limits}>
          <Row label={t('服务', 'Service')}>
            <Select aria-label={copy.service} value={policy.service} disabled={working} onChange={event => patch({ service: event.target.value })}>
              {services.filter(s => !s.disabled || s.service === policy.service).map(s => <option key={s.service} value={s.service}>{s.name}</option>)}
            </Select>
          </Row>
          <Row label={t('模型', 'Model')}>
            <Select aria-label={copy.model} value={policy.model} disabled={working} onChange={event => patch({ model: event.target.value })}>
              <option value="">{custom || copy.defaultModel}</option>
              {policy.model && !models.some(m => m.id === policy.model) && <option value={policy.model}>{policy.model}</option>}
              {models.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
            </Select>
          </Row>
          {['limit', 'daily'].map(key => (
            <Field key={key} label={copy[key]}>
              <input type="number" min="0.01" max={limits[key]} step="0.01" value={amount(key)} disabled={working}
                onChange={event => setTyped(now => ({ ...now, [key]: event.target.value }))} onBlur={() => send(key)}
                onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
            </Field>
          ))}
        </Group>
      ) : null}
      <div className="set-stack dj-summary" aria-live="polite">
        <Group>{summary.slice(0, 2).map(([label, text]) => <Row key={label} label={label}><Value>{text}</Value></Row>)}</Group>
        <Group>{summary.slice(2).map(([label, text]) => <Row key={label} label={label}><Value>{text}</Value></Row>)}
          <SwitchRow checked={policy.organize} disabled={working} onChange={event => patch({ organize: event.target.checked })} label={copy.organize} tip={copy.notes} />
        </Group>
      </div>
    </Columns>
    {policy.mode !== 'basic' && view.update.length > 0 && <p className="notice error">{view.update.join(' · ')} · {copy.update}</p>}
    {policy.mode !== 'basic' && view.signedOut && <p className="notice error">{copy.signIn}</p>}
    {!control && state.failure && <p className="notice error" role="alert">{reasonText(state.failure, t)}</p>}
  </>;
}

export function ReviewStatus({ active = true, detail = false }) {
  const { t } = useI18n();
  const { data, act, working } = useControl(active);
  const [confirm, setConfirm] = useState(null);
  if (!data) return null;
  const { review, issues, usage, last } = data;
  const left = Math.max(0, review.daily - usage.held - usage.spent);
  const target = item => [item.title, item.company, '#' + item.id.slice(0, 8)].filter(Boolean).join(' · ');
  const selected = issues.pending.find(item => item.id === confirm?.intent);
  const manage = async input => {
    if (await act(input)) setConfirm(null);
  };
  // Nothing to check or to decide: nothing to show.
  const reviewed = review.mode !== 'basic';
  if (!(reviewed && (last || issues.blocked.length)) && !issues.pending.length && review.mode !== 'independent' && !review.organize) return null;
  return (
    <div className={detail ? 'set-sheet dj-review' : 'dj-review'}>
      <h3>{t('投递核对', 'Application checks')}</h3>
      {review.mode !== 'basic' && last && (
        <div className="dj-review-card" role="status">
          {last.issues?.length ? last.issues.map((item, index) => <p key={index}><strong>{item.label}</strong> {reasonText(item.code, t)}</p>)
            : last.label && <strong>{last.label}</strong>}
          {last.selected && (
            <p>
              {t('页面读回', 'Page answer')} · {last.selected}
            </p>
          )}
          {!last.issues?.length && <p>{last.code === 'PASS' ? t('核对通过', 'Check passed') : reasonText(last.code, t)}</p>}
        </div>
      )}
      {(review.mode === 'independent' || review.organize) && <>
      <p>
        {t('今日审核剩余额度', 'Review budget remaining today')} · ${left.toFixed(3)} / ${review.daily}
      </p>
      {usage.unknown > 0 && (
        <p className="warn">{t('有费用待核实，按预留额计算。', 'Unresolved charges count against the limit.')}</p>
      )}
      {detail &&
        usage.phases.map(p => (
          <p key={p.phase}>
            {
              { before: t('填前预审', 'Pre-check'), after: t('填后复核', 'Readback'), organize: t('整理记忆', 'Memory') }[
                p.phase
              ]
            }
            {' · '}
            {p.calls} {t('次', 'calls')} · {p.tokens ?? '—'} tokens · {p.cost === null ? '—' : '$' + p.cost.toFixed(5)}
          </p>
        ))}
      </>}
      {review.mode !== 'basic' && issues.blocked.map(x => (
        <div key={x.rule} className="dj-review-card">
          <strong>
            {t('需核对的规则', 'Rule to check')} · {x.rule} × {x.hits}
          </strong>
          <p>{reasonText(x.reason, t)}</p>
          <button
            type="button"
            disabled={working}
            className="button"
            onClick={() => setConfirm({ type: 'clear', rule: x.rule })}
          >
            {t('已检查资料，重新审核', 'Recheck after reviewing profile')}
          </button>
        </div>
      ))}
      {issues.pending.map(x => (
        <div key={x.id} className="dj-review-card">
          <strong>{t('提交待核实', 'Unconfirmed submission')}</strong>
          <p>{target(x)}</p>
          <p>{new Date(x.created_at).toLocaleString()}</p>
          <div className="dj-controls">
            {['sent', 'not-sent'].map(decision => (
              <button
                type="button"
                key={decision}
                className="button"
                onClick={() => setConfirm({ type: 'reconcile', intent: x.id, decision })}
              >
                {decision === 'sent' ? t('已投出', 'Sent') : t('确认未投出', 'Not sent')}
              </button>
            ))}
          </div>
        </div>
      ))}
      {confirm && (!confirm.intent || selected) && (
        <div className="dj-review-card" role="alert">
          <strong>{selected ? target(selected) : confirm.rule}</strong>
          <p>
            {confirm.decision === 'sent'
              ? t('确认此岗位已投出，保留重投保护？', 'Mark this application as sent and keep duplicate protection?')
              : confirm.decision === 'not-sent'
                ? t(
                    '核对网站和邮箱后再解除重投保护。不会自动重发。',
                    'Check the site and email first. This unlocks future attempts without resending.'
                  )
                : t('确认已核实这项记录？', 'Have you verified this item?')}
          </p>
          <div className="dj-controls">
            <button type="button" className="button primary" disabled={working} onClick={() => manage(confirm)}>
              {t('确认', 'Confirm')}
            </button>
            <button type="button" className="link" onClick={() => setConfirm(null)}>
              {t('取消', 'Cancel')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
