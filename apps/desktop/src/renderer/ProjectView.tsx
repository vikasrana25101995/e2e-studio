import type { Project } from './data.ts';
import { TestsPane } from './TestsPane.tsx';

export function ProjectView({ project }: { project: Project }) {
  return (
    <>
      <section>
        <h1>{project.name}</h1>
        <p className="muted">{project.base_url}</p>
      </section>
      <TestsPane project={project} />
    </>
  );
}
