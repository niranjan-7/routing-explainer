import type { Reason, SkillDemand, TargetStatus, VerifyOutcome } from './types';

export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${String(m % 60).padStart(2, '0')}m`;
}

/** One plain-English line per reason a worker cannot take the task. */
export function reasonText(r: Reason): string {
  switch (r.code) {
    case 'expression_failed': {
      const where = r.scope === 'queue' ? 'Queue expression' : 'Step expression';
      return `${where} not met: ${r.clauses.join('; ') || 'no clause details'}`;
    }
    case 'activity_unavailable':
      return `Activity is "${r.activityName}", which is not available`;
    case 'no_capacity':
      return `At ${r.channel} capacity (${r.assigned}/${r.configured})`;
    case 'channel_unavailable':
      return `${r.channel} channel is unavailable for this worker`;
  }
}

export const STATUS_LABEL: Record<TargetStatus, string> = {
  current: 'Task is here now',
  passed: 'Passed',
  skipped: 'Skipped',
  upcoming: 'Not reached yet',
};

export const OUTCOME_LABEL: Record<VerifyOutcome, string> = {
  agree: 'Agrees',
  disagree: 'Disagrees',
  not_verifiable: 'Could not verify',
  twilio_rejected: 'TaskRouter rejected it',
  we_reject: 'We reject it, TaskRouter accepts it',
};

/** Both rules a worker must match, in brackets so that an OR inside one keeps its meaning. */
export function bothRules(queue: string | null, step: string | null): string {
  return queue && step ? `(${queue}) AND (${step})` : (queue ?? step ?? '');
}

/** `2026-12-21 23:22:16 UTC`, the same clock the timeline uses. */
export function formatMoment(iso: string): string {
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;
}

/** The periods the Functions accept. TaskRouter keeps 30 days of events. */
export const PAST_DAYS = [1, 7, 29];
export const periodText = (days: number): string =>
  days === 1 ? 'the last 24 hours' : `the last ${days} days`;

/** `skills: billing`, `level: 4 or more`. */
export function skillText({ attribute, op, value }: SkillDemand): string {
  const v = (Array.isArray(value) ? value : [value]).map(String).join(' or ');
  const text = {
    '==': v,
    HAS: v,
    IN: v,
    CONTAINS: `contains ${v}`,
    '>=': `${v} or more`,
    '<=': `${v} or less`,
    '>': `more than ${v}`,
    '<': `less than ${v}`,
  }[op];
  return `${attribute}: ${text}`;
}
