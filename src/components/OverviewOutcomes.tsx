import { useState } from 'react';
import { ArrowUpRight, ChevronRight, Flag, Layers } from 'lucide-react';
import type { Project } from '../../shared/types';
import { useApp } from '../lib/context';
import { navigate } from '../lib/model';
import { overviewDate, overviewPriorities, type OverviewWorkData } from '../lib/project-overview';
import { roadmapDelivery } from '../lib/roadmap-delivery';
import { PriorityItems, WorkDetails } from './OverviewWork';
import { ProjectIcon } from './ui';

export function OverviewOutcomes({ project, work }: { project: Project; work: OverviewWorkData }) {
  const { data } = useApp();
  const [selected, setSelected] = useState<string>();
  const [showAll, setShowAll] = useState(false);
  const priorities = overviewPriorities(project);
  const feature = priorities.find((entry) => entry.id === selected);
  const delivery = feature && roadmapDelivery(feature, data);
  if (!priorities.length) return <PriorityItems work={work} />;
  return (
    <section className="overview-priorities">
      <div className="section-heading">
        <h2>{priorities[0].horizon === 'current' ? 'Current focus' : 'Up next'}</h2>
        <button
          className="button ghost sm"
          onClick={() => navigate('project', project.id, 'roadmap')}
        >
          Roadmap <ArrowUpRight />
        </button>
      </div>
      <ul className="overview-rows">
        {(showAll ? priorities : priorities.slice(0, 3)).map((entry) => (
          <li key={entry.id}>
            <button className="priority-row" onClick={() => setSelected(entry.id)}>
              <Layers size={16} strokeWidth={1.7} />
              <span>
                <strong>{entry.title}</strong>
                {entry.summary && <small>{entry.summary}</small>}
              </span>
              {entry.status && <span className="priority-status">{entry.status}</span>}
              <ChevronRight size={14} />
            </button>
          </li>
        ))}
      </ul>
      {priorities.length > 3 && (
        <button
          className="text-button"
          aria-expanded={showAll}
          onClick={() => setShowAll(!showAll)}
        >
          {showAll ? 'Show less' : 'See all ' + priorities.length}
        </button>
      )}
      {feature && delivery && (
        <WorkDetails
          title={feature.title}
          work={work}
          items={delivery.items.filter((item) => item.status !== 'canceled')}
          close={() => setSelected(undefined)}
        >
          <div className="focus-detail">
            <div className="focus-meta">
              {feature.status && <strong>{feature.status}</strong>}
              {feature.targetDate && <span>Target {overviewDate(feature.targetDate)}</span>}
              {delivery.total > 0 && (
                <span>
                  {delivery.done} of {delivery.total} done
                </span>
              )}
            </div>
            {feature.summary && <p>{feature.summary}</p>}
            {feature.scope && <p>{feature.scope}</p>}
            {delivery.projects.map((linked) => (
              <button
                key={linked.id}
                onClick={() => {
                  setSelected(undefined);
                  navigate('project', linked.id, 'overview');
                }}
              >
                <ProjectIcon project={linked} size={15} /> {linked.name}
              </button>
            ))}
            {delivery.milestones.map((milestone) => (
              <button
                key={milestone.id}
                onClick={() => navigate('project', milestone.projectId, 'overview/' + milestone.id)}
              >
                <Flag size={14} /> {milestone.title}
              </button>
            ))}
            {!delivery.linked && <span className="muted">No work linked yet</span>}
          </div>
        </WorkDetails>
      )}
    </section>
  );
}
