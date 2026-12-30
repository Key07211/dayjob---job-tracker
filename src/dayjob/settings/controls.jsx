import { Check, ChevronRight, Minus, Plus } from 'lucide-react';
import { useI18n } from '../../i18n.jsx';
import { Tip } from '../Tip.jsx';

// The controls every settings screen is made of: groups of rows on one sheet, each row a name with its control at
// the right. The look is in settings.css, where plain .check-line and .option-row rows are drawn the same way, so
// that a row shared with another page (the browser's switches, the status check's) needs no second form.

// title: over the sheet, small; side: what stands at its right (a state, a total); help: the guide's question mark.
export function Group({ title, side, help, tip, as: Head = 'h3', headProps, bare = false, className = '', children, ...rest }) {
  return (
    <section className={`set-group${className ? ` ${className}` : ''}`} {...rest}>
      {title ? <Head className="set-head" {...headProps}><span>{title}</span>{help}{side ? <span className="set-side">{side}</span> : null}{tip ? <Tip>{tip}</Tip> : null}</Head> : null}
      {bare ? children : <div className="set-sheet">{children}</div>}
    </section>
  );
}
// Two groups side by side while there is room for both.
export const Columns = ({ children }) => <div className="set-columns">{children}</div>;

const Name = ({ label, sub }) => <span className="set-name">{label}{sub ? <small>{sub}</small> : null}</span>;

// A row that is a label belongs to the one control in it.
export function Row({ label, sub, tip, as: Part = 'div', className = '', children, ...rest }) {
  return <Part className={`set-row${className ? ` ${className}` : ''}`} {...rest}><Name label={label} sub={sub} />{children}{tip ? <Tip>{tip}</Tip> : null}</Part>;
}
export const Field = props => <Row as="label" {...props} />;
export const Value = ({ children }) => <span className="set-value">{children}</span>;

// A lamp and a word: on, off (something is missing) or neither.
export const Lamp = ({ on, off = false, children }) => <span className={`set-lamp${on ? ' on' : off ? ' off' : ''}`}><i aria-hidden="true" />{children}</span>;

export function SwitchRow({ label, sub, tip, className = '', ...input }) {
  return <label className={`set-row${className ? ` ${className}` : ''}`}><Name label={label} sub={sub} /><input type="checkbox" {...input} />{tip ? <Tip>{tip}</Tip> : null}</label>;
}

// A number: typed, or a step at a time. by: how far one press goes; onChange gets the text, as from the box.
export function StepRow({ label, sub, tip, unit, value, onChange, min, max, by = 1, disabled = false, className = '', ...input }) {
  const { t } = useI18n();
  const now = Number(value);
  const go = way => {
    const from = value === '' || !Number.isFinite(now) ? min : now;
    const next = way > 0 ? Math.floor(from / by) * by + by : Math.ceil(from / by) * by - by;
    onChange(String(Math.min(max, Math.max(min, next))));
  };
  return (
    <label className={`set-row set-step${className ? ` ${className}` : ''}`}>
      <Name label={label} sub={sub} />
      <span className="set-number"><input type="number" min={min} max={max} step={1} inputMode="numeric" value={value} disabled={disabled} onChange={event => onChange(event.target.value)} {...input} />
        {unit ? <span>{unit}</span> : null}</span>
      <span className="set-steps">
        <button type="button" disabled={disabled || now <= min} aria-label={t('减少', 'Less')} onClick={() => go(-1)}><Minus size={17} /></button>
        <button type="button" disabled={disabled || now >= max} aria-label={t('增加', 'More')} onClick={() => go(1)}><Plus size={17} /></button>
      </span>
      {tip ? <Tip>{tip}</Tip> : null}
    </label>
  );
}

const part = (value, min, max) => `${Math.min(100, Math.max(0, ((Number(value) || 0) - min) / (max - min) * 100))}%`;
// One track with a record for its knob. onChange gets the text, as from a number box.
export function Slider({ value, min, max, step = 1, onChange, ...input }) {
  return <input type="range" className="set-slider" min={min} max={max} step={step} value={Number(value) || 0} style={{ '--at': part(value, min, max) }}
    onChange={event => onChange(event.target.value)} {...input} />;
}
// tall: the name and the number over the track; otherwise all three in one line.
export function SliderRow({ label, sub, tip, shown, tall = false, className = '', ...slider }) {
  return (
    <label className={`set-row set-slide${tall ? ' tall' : ''}${className ? ` ${className}` : ''}`}>
      <Name label={label} sub={sub} /><Slider {...slider} /><b className="set-shown">{shown}</b>{tip ? <Tip>{tip}</Tip> : null}
    </label>
  );
}

// options: [value, name, props]. The pressed one's ground slides to where the choice is.
export function Segments({ value, options, onChange, label, className = '' }) {
  const at = options.findIndex(([option]) => option === value);
  return (
    <div className={`segmented set-segments${className ? ` ${className}` : ''}`} role="group" aria-label={label} style={{ '--count': options.length, '--at': Math.max(0, at) }}>
      {options.map(([option, name, props]) => <button key={option} type="button" className={option === value ? 'active' : ''} aria-pressed={option === value} onClick={() => onChange(option)} {...props}>{name}</button>)}
    </div>
  );
}

// One of several: a tick marks the one in force.
export function ChoiceRow({ label, sub, note, tag, tip, className = '', ...input }) {
  return (
    <label className={`set-row set-choice${className ? ` ${className}` : ''}`}>
      <input type="radio" {...input} />
      <span className="set-name"><span>{label}{tag ? <em>{tag}</em> : null}</span>{sub ? <small>{sub}</small> : null}</span>
      {note ? <Value>{note}</Value> : null}<Check className="set-tick" size={21} strokeWidth={3} aria-hidden="true" />{tip ? <Tip>{tip}</Tip> : null}
    </label>
  );
}

// A row that opens something, and one that does something.
export function LinkRow({ label, sub, value, tip, className = '', ...button }) {
  return <button type="button" className={`set-row set-link${className ? ` ${className}` : ''}`} {...button}><Name label={label} sub={sub} />{value ? <Value>{value}</Value> : null}<ChevronRight size={17} aria-hidden="true" />{tip ? <Tip>{tip}</Tip> : null}</button>;
}
export function ActionRow({ icon: Icon, children, className = '', ...button }) {
  return <button type="button" className={`set-row set-action${className ? ` ${className}` : ''}`} {...button}>{Icon ? <Icon size={18} aria-hidden="true" /> : null}<span className="set-name">{children}</span></button>;
}
