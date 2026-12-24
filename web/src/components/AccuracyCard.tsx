/** Activity's top card: the accuracy numbers in plain terms, with the full report a click away (#eval). */
import { useEffect, useState } from "react";
import { ArrowRight } from "lucide-react";
import { api, ago } from "../lib/api";
import type { Live } from "../hooks/useLive";
import { Btn, Card, Stat } from "./ui";
import { useStart } from "./Sync";
import { reasonFor } from "../lib/reasons";
import type { LiveRate, Simple } from "../pages/EvalReport";

export function AccuracyCard({ live }: { live: Live }) {
  const [d, setD] = useState<{ at: string; simple: Simple | null; live: LiveRate } | null | undefined>(undefined);
  const start = useStart(live);
  useEffect(() => { void api("GET", "/api/eval/latest").then(setD).catch(() => setD(null)); }, [live.lastRun?.id]);
  const sm = d?.simple;
  const p = (x: number) => Math.round(x * 100);
  return (
    <Card title="Accuracy" sub={d ? <>Per 100 new bookmarks, from the accuracy test {ago(d.at)}.</> : d === null ? "No accuracy test yet." : "Loading…"}
      right={<a href="#eval" className="inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[13.5px] font-medium text-ink ring-1 ring-inset ring-[#e6e6e6] transition hover:bg-[#f7f7f7]">Full report <ArrowRight size={14} /></a>}>
      {sm ? (
        <div className="grid grid-cols-2 gap-x-6 gap-y-6 lg:grid-cols-4 lg:divide-x lg:divide-[#f0f0f0] [&>*]:lg:pl-7 [&>*:first-child]:lg:pl-0">
          <Stat label="Right, no action needed" value={p(sm.all.right_no_action)} tone="good" sub="of 100" />
          <Stat label="Filed Unsure" value={p(sm.all.unsure)} sub={`${p(sm.all.unsure_right)}% of them right`} />
          <Stat label="Right folder, first guess" value={`${p(sm.all.right_first)}%`} sub={`your hard posts ${p(sm.yours.right_first)}%`} />
          <Stat label="You moved, last 30 days" value={d!.live.rate == null ? "–" : `${p(d!.live.rate)}%`} sub={d!.live.rate == null ? "no Refresh yet" : `${d!.live.moved} of ${d!.live.filed} filed on Refresh`} />
        </div>
      ) : d === null ? (
        <Btn kind="primary" size="sm" disabled={!!live.progress} reason={reasonFor(live)} onClick={() => start("/api/eval/run", {}, "Accuracy test started")}>Run accuracy test</Btn>
      ) : <div className="skel h-20" />}
    </Card>
  );
}
