import { useEffect, useState } from 'react';
import type { Project } from './data.ts';
import { TestsPane } from './TestsPane.tsx';
import { VariablesPanel } from './VariablesPanel.tsx';

export function ProjectView({ project }: { project: Project }) {
  const [tab, setTab] = useState<'tests' | 'variables'>('tests');
  useEffect(() => setTab('tests'), [project.id]);

  return (
    <>
      <section>
        <h1>{project.name}</h1>
        <p className="muted">{project.base_url}</p>
        <div role="tablist" className="row">
          <button role="tab" aria-selected={tab === 'tests'} className={tab === 'tests' ? 'active' : ''} onClick={() => setTab('tests')}>
            Tests
          </button>
          <button
            role="tab"
            aria-selected={tab === 'variables'}
            className={tab === 'variables' ? 'active' : ''}
            onClick={() => setTab('variables')}
          >
            Variables
          </button>
        </div>
      </section>
      {tab === 'tests' ? <TestsPane project={project} /> : <VariablesPanel projectId={project.id} />}
    </>
  );
}
