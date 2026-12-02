import type { PostTargetInfo } from "../../lib/api";
import { groupByPost } from "../../lib/postGroups";
import { CalendarEventCard, CalendarPhoneCardBody } from "../CalendarCard";

/**
 * The calendar video a one-click made its landing page for, drawn with the
 * calendar's own card (J1's components/CalendarCard): thumbnail, title, time,
 * status and platforms, exactly as on the calendar. Nothing until the
 * scheduled post is in hand.
 */
export default function LandingVideoCard({ posts, title, phone }: { posts: PostTargetInfo[]; title: string; phone: boolean }) {
  const g = groupByPost(posts.filter((p) => p.scheduledAt))[0];
  if (!g) return null;
  return phone ? (
    <div className="mb-post lp-calcard">
      <div className="mb-postin">
        <CalendarPhoneCardBody group={g} held={false} />
      </div>
    </div>
  ) : (
    <div className="lp-calcard">
      <CalendarEventCard group={g} held={false} title={title} draggable={false} onClick={() => undefined} />
    </div>
  );
}
