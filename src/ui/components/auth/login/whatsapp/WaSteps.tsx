/**
 * WaSteps: numbered short instructions shown next to the QR or the pairing code.
 */
export default function WaSteps({ steps }: { steps: string[] }) {
  return (
    <ol className="flex flex-col gap-2 text-sm text-foreground/80 text-left">
      {steps.map((step, i) => (
        <li key={step} className="flex items-start gap-3">
          <span className="size-6 shrink-0 rounded-full bg-muted text-xs font-semibold flex items-center justify-center tabular-nums">{i + 1}</span>
          <span className="pt-0.5 min-w-0">{step}</span>
        </li>
      ))}
    </ol>
  );
}
