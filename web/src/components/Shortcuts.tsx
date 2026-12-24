import { X } from "lucide-react";

const ROWS: [string, string][] = [
  ["j / k", "Next / previous post"],
  ["Enter", "Open the selected post"],
  ["o", "Open on X"],
  ["← / →", "Previous / next inside the detail view"],
  ["⌘K or /", "Search"],
  ["⌘/Shift-click", "Combine folders"],
  ["s", "Shuffle (rediscover)"],
  ["i", "Toggle pins / images only"],
  ["Esc", "Close"],
  ["?", "This help"],
];

export function Shortcuts({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[80] grid place-items-center p-4" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/30 backdrop-blur-[2px]" onClick={onClose} />
      <div className="relative w-full max-w-sm rounded-[22px] bg-white p-5 shadow-[0_0_0_1px_rgba(0,0,0,.05),0_40px_100px_-24px_rgba(0,0,0,.4)]">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-[15px] font-semibold">Keyboard shortcuts</h2>
          <button type="button" onClick={onClose} className="rounded-full p-1.5 text-faint hover:bg-canvas hover:text-ink"><X size={16} /></button>
        </div>
        <ul className="space-y-2">
          {ROWS.map(([k, d]) => (
            <li key={k} className="flex items-center justify-between text-[13px]">
              <span className="text-mute">{d}</span>
              <kbd className="rounded-md border border-line bg-canvas px-1.5 py-0.5 font-sans text-[12px] text-ink-2">{k}</kbd>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
