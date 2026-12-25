/**
 * Stand-in page for modules that ship in a later milestone.
 * Keeps the route + nav wiring real while the feature is built.
 */
export function PlaceholderPage({ title, milestone }: { title: string; milestone: string }) {
  return (
    <div className="placeholder">
      <h2>{title}</h2>
      <p>Coming in milestone {milestone}</p>
    </div>
  )
}
