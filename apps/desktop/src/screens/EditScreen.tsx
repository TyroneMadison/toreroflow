import { useState } from "react";
import { useAppState } from "../state/AppState";
import { setQuery, useRoute } from "../lib/routes";
import { useIsPhone } from "../lib/phone";
import AnalyzeHome from "../editor/analyze/AnalyzeHome";
import AnalysisDetail from "../editor/analyze/AnalysisDetail";
import IdeasHome from "../editor/ideas/IdeasHome";
import { Empty } from "../components/states";

type EditArea = "analyze" | "ideas";

const AREAS: { id: EditArea; label: string }[] = [
  { id: "analyze", label: "Analyze" },
  { id: "ideas", label: "Ideas" },
];

/** The phone head's one line under Analyze's title (mobile pass). Ideas brings its own masthead. */
const PHONE_SUB = "Scores the words, the pace and the frames. Never claims platform numbers.";

export default function EditScreen() {
  const { selectedClient } = useAppState();
  // The open area lives in ?area so the phone tab bar can link straight to Ideas.
  const routeArea = useRoute().area;
  // "super" is Ideas scrolled to Super generate (the phone Create sheet). Any
  // other or old area (edit, clips, kit, assets) opens Analyze.
  const area: EditArea = routeArea === "super" || routeArea === "ideas" ? "ideas" : "analyze";
  const setArea = (a: EditArea) => setQuery({ area: a === "analyze" ? null : a });
  const isPhone = useIsPhone();
  // The analysis being read. The screen remounts per brand (keyed in
  // App.tsx), so an analysis never survives a brand switch.
  const [openAnalysisId, setOpenAnalysisId] = useState<string | null>(null);
  const deeper = area === "analyze" && !!openAnalysisId;

  if (!selectedClient) {
    return (
      <section className="screen active" data-screen="edit" data-state="empty">
        <div className="topbar">
          <div className="h">
            <h2>Studio</h2>
          </div>
        </div>
        <div className="stage">
          <Empty
            screen="edit"
            title="No brand selected"
            hint="Pick a brand in the dock to analyze videos and plan ideas for it."
          />
        </div>
      </section>
    );
  }

  return (
    <section className="screen active" data-screen="edit" data-state="ready">
      <div className="topbar">
        <div className="h">
          <h2>Studio</h2>
          <p>Score and plan videos for {selectedClient.name}.</p>
        </div>
      </div>
      <div className="stage">
        {/* Phones: one head (eyebrow, the area's title, one line) and the area
            chips, both gone on a deeper page (an analysis), which brings its
            own bar. The shared page head is hidden here. */}
        {isPhone && !deeper && area !== "ideas" && (
          <header className="mb-head mb-studiohead">
            <div>
              <div className="mb-eyebrow">Studio</div>
              <h1 className="mb-h1">Analyze</h1>
              <p className="mb-sub">{PHONE_SUB}</p>
            </div>
          </header>
        )}
        {/* Ideas has its own tab in the phone tab bar, so no area chips there either. */}
        {!(isPhone && (deeper || area === "ideas")) && (
        <div className="seg areas" style={{ display: "inline-flex", marginBottom: 16 }}>
          {AREAS.map((a) => (
            <span
              key={a.id}
              className={area === a.id ? "on" : ""}
              onClick={() => setArea(a.id)}
            >
              {a.label}
            </span>
          ))}
        </div>
        )}
        {area === "analyze" ? (
          openAnalysisId ? (
            <AnalysisDetail
              analysisId={openAnalysisId}
              onBack={() => setOpenAnalysisId(null)}
            />
          ) : (
            <AnalyzeHome clientId={selectedClient.id} onOpen={setOpenAnalysisId} />
          )
        ) : (
          // Phones reach Ideas from its own tab, so no area switch rides in its masthead.
          <IdeasHome clientId={selectedClient.id} focusSuper={routeArea === "super"} />
        )}
      </div>
    </section>
  );
}
