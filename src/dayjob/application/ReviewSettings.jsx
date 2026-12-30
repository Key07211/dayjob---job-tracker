import { useState } from 'react';
import { Check, ShieldCheck, Trash2 } from 'lucide-react';
import { useI18n } from '../../i18n.jsx';
import { useDirty } from '../settings-draft.js';
import { Select } from '../groove/Picker.jsx';
import { Tip } from '../Tip.jsx';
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
            <select value={draft[key]} onChange={e => option(key, e.target.value)}>
              {choices.map(([val, cn, us]) => (
                <option key={val} value={val}>
                  {t(cn, us)}
                </option>
              ))}
            </select>
          </label>
        ))}
        {['validFrom', 'validThrough'].map((key, i) => (
          <label key={key}>
            {i ? t('有效期至', 'Valid through') : t('生效日期', 'Valid from')}
            <input type="date" value={draft[key] || ''} onChange={e => option(key, e.target.value)} />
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
  return <ProfileFields state={state} {...props} />;
}

export function ProfileFields({ state, after }) {
  const { t } = useI18n();
  const [edit, setEdit] = useState(null);
  const data = state.data;
  const profile = data?.profile;
  if (!profile) return state.failure ? <p role="alert">{reasonText(state.failure, t)}</p> : null;
  return (
    <div className="dj-review" data-profile-sync="">
      <div className="dj-line">
        <h3>{t('资料同步与冲突', 'Profile sync and conflicts')}</h3>
        <span className="chip">
          {profile.blocked
            ? t('复核前待确认', 'Confirm before review')
            : profile.acknowledged
              ? t('已同步', 'Synced')
              : t('桌面待刷新', 'Refresh pending')}{' '}
          · {profile.revision}
        </span>
      </div>
      <p className="hint">
        {t(
          '按国家核对工作许可和担保。申请时仍会使用你的记忆，同意或签署由你本人决定。',
          'Check authorization and sponsorship by country. Your notes remain available during applications. You decide on consent and signatures.'
        )}
      </p>
      <div className="dj-controls">
        <select
          value={profile.mode}
          aria-label={t('同步方式', 'Sync mode')}
          onChange={e => state.act({ type: 'mode', mode: e.target.value })}
          disabled={state.working}
        >
          <option value="immediate">{t('保存后立即同步', 'Sync on save')}</option>
          <option value="batch">{t('集中确认', 'Review together')}</option>
          <option value="manual">{t('仅手动同步', 'Manual sync')}</option>
        </select>
        <button className="button" type="button" onClick={() => setEdit({})}>
          {t('新增国家', 'Add country')}
        </button>
        {profile.pending.length > 0 && data.review.organize && (
          <button type="button" className="button" onClick={() => state.act({ type: 'organize' })} disabled={state.working}>
            {t('整理待确认记忆', 'Organize pending notes')}
          </button>
        )}
      </div>
      {!!profile.unverified.length && (
        <div className="dj-review-card">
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
      {[...profile.pending, ...profile.confirmed].map(item => (
        <button type="button" key={item.id} className="dj-fact-row" onClick={() => setEdit(item)}>
          <strong>
            {item.proposal.country || t('范围未定', 'No scope')} ·{' '}
            {item.expired
              ? t('已过期', 'Expired')
              : item.conflict
                ? t('有冲突', 'Conflict')
                : item.status === 'confirmed'
                  ? t('已确认', 'Confirmed')
                  : item.status === 'organizing'
                    ? t('整理中', 'Organizing')
                    : t('查看并确认', 'Review changes')}
          </strong>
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
      {state.failure && (
        <p className="warn" role="alert">
          {reasonText(state.failure, t)}
        </p>
      )}
    </div>
  );
}

export function ReviewSettings({ active = false, control, children }) {
  const { t } = useI18n();
  const own = useControl(active && !control);
  const state = control || own;
  const view = useReviewMode(state, active, t);
  if (!view) return children;
  const { copy, rows, policy, summary, services, models, working, patch, custom } = view;
  return <>
    <div className="dj-combination">
      {children && <div className="dj-choice-card">
        <h3>{copy.tier} <Tip>{copy.tip}</Tip></h3>
        {children}
      </div>}
      <div className="dj-choice-card dj-mode">
        <h3><ShieldCheck size={17} /> {copy.title} <Tip>{copy.fallback}</Tip></h3>
        <div role="radiogroup" aria-label={copy.title}>
          {modes.map(mode => (
            <label key={mode} className="dj-mode-row" data-selected={policy.mode === mode}>
              <input type="radio" name="review-mode" checked={policy.mode === mode} disabled={working}
                onChange={() => patch({ mode })} />
              <span><strong>{rows[mode][0]}</strong><span>{rows[mode][1]}</span><small>{rows[mode][2]}</small></span>
            </label>
          ))}
        </div>
        {policy.mode === 'basic' && <small>{copy.basicNote}</small>}
        {policy.mode === 'independent' && <>
          <label>{copy.service}
            <Select aria-label={copy.service} value={policy.service} disabled={working}
              onChange={event => patch({ service: event.target.value })}>
              {services.map(s => <option key={s.service} disabled={s.disabled} value={s.service}>{s.name}</option>)}
            </Select>
          </label>
          <label>{copy.model}
            <Select aria-label={copy.model} value={policy.model} disabled={working}
              onChange={event => patch({ model: event.target.value })}>
              <option value="">{custom || copy.defaultModel}</option>
              {policy.model && !models.some(m => m.id === policy.model) && <option value={policy.model}>{policy.model}</option>}
              {models.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
            </Select>
          </label>
          <div className="dj-fact-grid">
            {['limit', 'daily'].map(key => (
              <label key={key}>{copy[key]}
                <input key={policy[key]} type="number" min="0.01" max={key === 'limit' ? 25 : 500}
                  step="0.01" defaultValue={policy[key]} disabled={working}
                  onBlur={({ target }) => {
                    if (!target.validity.valid || !target.value) target.value = policy[key];
                    else if (Number(target.value) !== policy[key]) patch({ [key]: Number(target.value) });
                  }} />
              </label>
            ))}
          </div>
          <small>{copy.limits}</small>
        </>}
        {policy.mode !== 'basic' && view.update.length > 0 && <p className="warn">{view.update.join(' · ')} · {copy.update}</p>}
        {policy.mode !== 'basic' && view.signedOut && <p className="warn">{copy.signIn}</p>}
        <label className="check-line">
          <input type="checkbox" checked={policy.organize} disabled={working}
            onChange={event => patch({ organize: event.target.checked })} />
          {copy.organize} <Tip>{copy.notes}</Tip>
        </label>
      </div>
    </div>
    <div className="dj-summary" aria-live="polite">
      <h3>{copy.combination}</h3>
      <dl>{summary.map(([label, text]) => <div key={label}><dt>{label}</dt><dd>{text}</dd></div>)}</dl>
    </div>
    {!control && state.failure && <p role="alert">{reasonText(state.failure, t)}</p>}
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
  return (
    <div className="dj-review">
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
