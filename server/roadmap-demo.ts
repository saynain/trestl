import { randomUUID } from 'node:crypto';
import type { Roadmap, RoadmapFeature } from '../shared/types.ts';

const initiative = (
  title: string,
  summary: string,
  area: string,
  horizon: RoadmapFeature['horizon'],
  status: string,
  rationale = '',
): RoadmapFeature => ({
  id: randomUUID(),
  title,
  summary,
  area,
  horizon,
  status,
  rationale,
  scope: '',
  targetDate: null,
});

export function demoRoadmap(reviewedAt: string): Roadmap {
  return {
    revision: 1,
    headline: 'Safer operations now. A simpler developer experience next.',
    reviewedAt,
    reviewNote: 'Self-service onboarding moved to Up next',
    features: [
      initiative(
        'Safer platform upgrades',
        'Reduce rollout risk and make recovery predictable.',
        'Reliability',
        'current',
        'In progress',
      ),
      initiative(
        'Service ownership',
        'Make operational responsibility clear for every service.',
        'Operations',
        'current',
        'Needs a decision',
      ),
      initiative(
        'Self-service onboarding',
        'Help teams launch services without manual setup.',
        'Developer experience',
        'next',
        'Waiting for approval',
      ),
      initiative(
        'SLO dashboards',
        'Agree how we measure and report service health.',
        'Reliability',
        'next',
        'Planning',
      ),
      initiative(
        'Preview environments',
        'Test changes safely before they reach production.',
        'Developer experience',
        'future',
        'Exploring',
      ),
      initiative(
        'Cost visibility',
        'Understand spending by team and namespace.',
        'Efficiency',
        'future',
        'Under consideration',
      ),
      initiative(
        'Multi-region platform',
        '',
        'Reliability',
        'deferred',
        '',
        'Reliability work takes precedence. Revisit when expansion requires it.',
      ),
      initiative(
        'Custom developer portal',
        '',
        'Developer experience',
        'deferred',
        '',
        'Validate the standard onboarding path first.',
      ),
    ],
  };
}

export function teamRoadmap(reviewedAt: string): Roadmap {
  const workload = initiative(
    'Fairer on-call schedules',
    'Find out where the workload is uneven and agree on one change to try.',
    'Workload',
    'current',
    'Gathering feedback',
  );
  const retrospective = initiative(
    'Team retrospective',
    'Choose one way to make collaboration easier.',
    'Teamwork',
    'current',
    'Planning',
  );
  const priorities = initiative(
    'Next quarter’s priorities',
    'Decide what the team can take on and what to postpone.',
    'Planning',
    'next',
    'Awaiting team input',
  );
  priorities.prerequisiteIds = [workload.id, retrospective.id];
  return {
    revision: 1,
    headline: 'Balance the workload and make time to learn from each other.',
    reviewedAt,
    reviewNote: 'The team suggested a monthly learning afternoon.',
    features: [
      workload,
      retrospective,
      priorities,
      initiative(
        'Monthly learning afternoon',
        'Invite teammates to host a short workshop or share a skill.',
        'Learning',
        'future',
        'Exploring',
      ),
    ],
  };
}
