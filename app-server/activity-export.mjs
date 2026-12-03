const CATEGORY_LABELS = new Map([
  ['focused_work', 'Focused work'],
  ['useful_communication', 'Useful communication'],
  ['administration', 'Administration'],
  ['break', 'Break'],
  ['personal', 'Personal'],
  ['distraction', 'Distraction'],
  ['unclassified', 'Unclassified'],
]);

function markdown(value) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/\\/g, '\\\\').replace(/([\[\]*_`#])/g, '\\$1')
    .replace(/\r?\n/g, ' ');
}

function duration(milliseconds) {
  const seconds = Math.floor(milliseconds / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  const parts = [];
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  if (remainder || parts.length === 0) parts.push(`${remainder}s`);
  return parts.join(' ');
}

const date = milliseconds => new Date(milliseconds).toISOString().slice(0, 10);
const time = milliseconds => new Date(milliseconds).toISOString().slice(11, 16);

function renderActivityMarkdown(day) {
  const startDate = date(day.from);
  const endDate = date(day.to);
  const range = startDate === endDate
    ? `${startDate} ${time(day.from)}–${time(day.to)} UTC`
    : `${startDate} ${time(day.from)}–${endDate} ${time(day.to)} UTC`;
  const projects = new Map(day.projects.map(project => [project.projectId, project.label]));
  const cards = [...day.cards].sort((left, right) =>
    left.startedAt - right.startedAt || left.endedAt - right.endedAt || left.id.localeCompare(right.id));
  const lines = [
    `# Vigil activity — ${startDate}`,
    '',
    `Range: ${range}`,
    '',
    '## Totals',
    '',
    `- Active: ${duration(day.totals.activeMs)}`,
    `- Focused work: ${duration(day.totals.focusedMs)}`,
    `- Distraction: ${duration(day.totals.distractionMs)}`,
    `- Switches: ${day.totals.switches}`,
    '',
    '## Activity',
    '',
  ];
  for (const card of cards) {
    const fields = [
      `${time(card.startedAt)}–${time(card.endedAt)}`,
      `**${markdown(card.displayName)}**`,
      CATEGORY_LABELS.get(card.category),
    ];
    const project = card.projectId === null ? null : projects.get(card.projectId);
    if (project) fields.push(markdown(project));
    fields.push(duration(card.activeMs));
    lines.push(`- ${fields.join(' — ')}`);
  }
  return `${lines.join('\n')}\n`;
}

function trackerDay(input) {
  const integer = value => Number.isSafeInteger(value) && value >= 0;
  const text = (value, maximum) => typeof value === 'string' && value.length > 0 && value.length <= maximum;
  const invalid = () => { throw new TypeError('invalid TrackerClient day projection'); };
  if (!input || typeof input !== 'object' || !integer(input.from) || !integer(input.to) ||
      input.from >= input.to || input.to - input.from > 93_600_000 ||
      !input.totals || !['activeMs', 'focusedMs', 'distractionMs', 'switches']
        .every(key => integer(input.totals[key])) || !Array.isArray(input.projects) ||
      input.projects.length > 64 || !Array.isArray(input.cards) || input.cards.length > 10_000) invalid();
  const projects = input.projects.map(project => {
    if (!project || typeof project !== 'object' || !text(project.projectId, 128) ||
        !(project.label === null || text(project.label, 128))) invalid();
    return { projectId: project.projectId, label: project.label };
  });
  const projectIds = new Set(projects.map(project => project.projectId));
  if (projectIds.size !== projects.length) invalid();
  const cards = input.cards.map(card => {
    if (!card || typeof card !== 'object' || !text(card.id, 128) || !integer(card.startedAt) ||
        !integer(card.endedAt) || card.startedAt < input.from || card.endedAt > input.to ||
        card.startedAt >= card.endedAt || !integer(card.activeMs) || card.activeMs === 0 ||
        card.activeMs > card.endedAt - card.startedAt || !text(card.displayName, 255) ||
        !CATEGORY_LABELS.has(card.category) ||
        !(card.projectId === null || projectIds.has(card.projectId))) invalid();
    return { id: card.id, startedAt: card.startedAt, endedAt: card.endedAt, activeMs: card.activeMs,
      displayName: card.displayName, category: card.category, projectId: card.projectId };
  });
  if (new Set(cards.map(card => card.id)).size !== cards.length ||
      cards.reduce((total, card) => total + card.activeMs, 0) !== input.totals.activeMs) invalid();
  return { from: input.from, to: input.to, totals: { ...input.totals }, projects, cards };
}

export function exportTrackerMarkdown(input) {
  return renderActivityMarkdown(trackerDay(input));
}
