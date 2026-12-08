/** A test's description, collapsed until opened. */
export function Description({ text }: { text: string }) {
  return (
    <details className="test-desc">
      <summary>Description</summary>
      <p>{text}</p>
    </details>
  );
}
