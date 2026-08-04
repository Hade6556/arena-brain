export function Toasts({ toasts }: { toasts: string[] }) {
  if (toasts.length === 0) return null;
  return (
    <div className="toasts">
      {toasts.map((toast, i) => (
        <div key={`${i}-${toast}`} className="toast">
          {toast}
        </div>
      ))}
    </div>
  );
}
