import { Network } from 'lucide-react';
import { useApp } from '../lib/context';
import { navigate } from '../lib/model';
import type { CanvasLink } from '../../shared/types';

export function CanvasBacklinks({ kind, id }: { kind: CanvasLink['kind']; id: string }) {
  const { data } = useApp();
  const links = data.canvasLinks?.filter((l) => l.kind === kind && l.targetId === id) ?? [];
  if (!links.length) return null;
  return (
    <section className="item-section canvas-backlinks" aria-label="Appears on canvases">
      <div className="item-section-heading">
        <h3>Appears on canvases</h3>
      </div>
      <div className="item-rows">
        {links.map((l) => {
          const canvas = data.canvases?.find((c) => c.id === l.canvasId);
          return (
            canvas && (
              <button
                className="item-row"
                key={l.id}
                onClick={() =>
                  navigate('project', canvas.projectId, 'canvases/' + canvas.id + '/map/' + l.id)
                }
              >
                <Network size={15} />
                <span className="item-row-title">{canvas.title}</span>
              </button>
            )
          );
        })}
      </div>
    </section>
  );
}
