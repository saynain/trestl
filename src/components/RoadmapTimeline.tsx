import { CheckCircle2, ChevronRight, Diamond, Flag, Plus } from 'lucide-react';
import type { Milestone, RoadmapFeature } from '../../shared/types';
import { useApp } from '../lib/context';
import { shortDate, today } from '../lib/model';
import { roadmapDate, roadmapTimeline } from '../lib/roadmap-view';
import { MilestoneItems, MilestoneProgress } from './MilestoneItems';
import { HorizonLabel } from './RoadmapBoard';

interface MilestoneProps {
  milestones: Milestone[];
  fromMilestone?: (milestone: Milestone) => void;
}

function MilestoneRow({
  milestone,
  fromMilestone,
  timeline,
}: {
  milestone: Milestone;
  fromMilestone?: MilestoneProps['fromMilestone'];
  timeline?: boolean;
}) {
  const { data } = useApp();
  const late = !milestone.completed && milestone.dueDate && milestone.dueDate < today();
  const Icon = milestone.completed ? CheckCircle2 : Flag;
  return (
    <details className="roadmap-milestone">
      <summary className="roadmap-event">
        <span className={`roadmap-event-date ${late ? 'overdue' : ''}`}>
          {timeline
            ? shortDate(milestone.dueDate)
            : milestone.dueDate
              ? roadmapDate(milestone.dueDate)
              : 'No date'}
        </span>
        <Icon size={15} className="roadmap-marker" aria-hidden="true" />
        <span className="roadmap-event-name">
          <strong>{milestone.title}</strong>
          <span>{data.projects.find((p) => p.id === milestone.projectId)?.name}</span>
        </span>
        <MilestoneProgress milestone={milestone} />
        <span className="roadmap-event-type">
          {milestone.completed ? 'Completed' : late ? 'Overdue' : 'Milestone'}
        </span>
        <ChevronRight className="milestone-chevron" size={15} aria-hidden="true" />
      </summary>
      <MilestoneItems milestone={milestone} />
      {fromMilestone && (
        <button className="button sm roadmap-start" onClick={() => fromMilestone(milestone)}>
          <Plus size={14} /> Create linked initiative
        </button>
      )}
    </details>
  );
}

export function RoadmapMilestones({ milestones, fromMilestone }: MilestoneProps) {
  if (!milestones.length) return null;
  return (
    <section className="roadmap-checkpoints" aria-label="Milestones">
      <h3>
        <Flag size={16} /> Milestones <span className="roadmap-count">{milestones.length}</span>
      </h3>
      {milestones.map((milestone) => (
        <MilestoneRow key={milestone.id} milestone={milestone} fromMilestone={fromMilestone} />
      ))}
    </section>
  );
}

export function RoadmapTimeline({
  features,
  milestones,
  open,
  fromMilestone,
}: MilestoneProps & {
  features: RoadmapFeature[];
  open: (id: string) => void;
}) {
  const groups = roadmapTimeline(features, milestones);
  if (!groups.length)
    return <p className="roadmap-empty">Add an initiative or milestone to start your timeline.</p>;
  return (
    <div className="roadmap-timeline">
      {groups.map(({ month, entries }) => (
        <section key={month}>
          <h3>
            {month
              ? new Date(month + '-01T12:00:00').toLocaleDateString('en-GB', {
                  month: 'long',
                  year: 'numeric',
                })
              : 'No date set'}
          </h3>
          {entries.map((entry) => {
            if ('milestone' in entry)
              return (
                <MilestoneRow
                  key={`milestone-${entry.milestone.id}`}
                  milestone={entry.milestone}
                  timeline
                  fromMilestone={fromMilestone}
                />
              );
            const { feature, date } = entry;
            return (
              <button
                key={feature.id}
                className={`roadmap-event horizon-${feature.horizon}`}
                onClick={() => open(feature.id)}
                aria-label={`View ${feature.title}`}
              >
                <span className="roadmap-event-date">{shortDate(date)}</span>
                <Diamond size={13} className="roadmap-marker" fill="currentColor" />
                <span className="roadmap-event-name">
                  <strong>{feature.title}</strong>
                  <span>{feature.area}</span>
                </span>
                {feature.status && <span className="roadmap-event-status">{feature.status}</span>}
                <span className="roadmap-event-type">
                  <HorizonLabel horizon={feature.horizon} />
                </span>
                <ChevronRight size={15} className="milestone-chevron" />
              </button>
            );
          })}
        </section>
      ))}
    </div>
  );
}
