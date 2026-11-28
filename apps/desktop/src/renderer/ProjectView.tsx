import { useState } from 'react';
import type { Project } from './data.ts';
import { TestsPane } from './TestsPane.tsx';
import { VariablesPanel } from './VariablesPanel.tsx';

export function ProjectView({ project }: { project: Project }) {
  const [tab, setTab] = useState<'tests' | 'variables'>('tests');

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
      {/* Both panes stay mounted so a run survives tab switches. */}
      <div hidden={tab !== 'tests'}>
        <TestsPane project={project} />
      </div>
      <div hidden={tab !== 'variables'}>
        <VariablesPanel projectId={project.id} />
      </div>
    </>
  );
}
