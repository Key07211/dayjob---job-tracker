// 申请账单: the one line under a reply that worked on an application, once Dayjob has written its bill (see
// server/assistant/bill.mjs): the company, the steps, what it cost, and the three dearest tools. For CLI sign-ins the
// dollars are what the tokens would have cost at API prices, marked ≈ as the step usage above it is.
// bill: { company, job, steps, cost, engine, top: [{ tool, cost }] }; t: (zh, en) => text.
const money = value => (typeof value === 'number' ? `$${value.toFixed(4)}` : '');

export const estimatedBill = bill => bill.engine?.endsWith('-cli') || bill.estimated;

export function billLine(bill, t) {
  if (!bill) return '';
  const about = estimatedBill(bill) ? '≈ ' : '';
  const name = bill.company || bill.job || t('这个岗位', 'this job');
  const tools = (bill.top || []).map(item => `${item.tool}${money(item.cost) ? ` ${about}${money(item.cost)}` : ''}`);
  return [
    t(`这次申请：${name}`, `This application: ${name}`),
    t(`${bill.steps} 步`, `${bill.steps} ${bill.steps === 1 ? 'step' : 'steps'}`),
    ...(money(bill.cost) ? [`${about}${money(bill.cost)}`] : [t('费用未知', 'Cost unknown')]),
    ...(tools.length ? [t(`最费的工具：${tools.join('、')}`, `dearest tools: ${tools.join(', ')}`)] : []),
  ].join(' · ');
}
