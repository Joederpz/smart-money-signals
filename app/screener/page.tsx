import { redirect } from "next/navigation";

// /screener is an old route that pre-dates the kind-filter system on the
// home page. Redirect to the home page with filters surfaced — same data,
// better UX, no orphan empty page.
export default function Screener() {
  redirect("/?minScore=30");
}
