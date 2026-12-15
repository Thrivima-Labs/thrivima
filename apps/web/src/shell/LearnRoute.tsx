/** The Learn page, loaded on the first visit to #/learn: it is not part of the first screen. */
import { lazy, Suspense } from "react";
import type { LessonMeta as Lesson } from "../learn/content";
import { Spinner } from "../ui";

const LearnPage = lazy(() => import("../learn/Learn"));

export function LearnRoute(props: { topic?: string; go: (p: string) => void; onStartLesson: (l: Lesson) => void; lessonNote?: (l: Lesson) => string | null }) {
  return (
    <Suspense
      fallback={
        <div className="sh-page-center sh-learn-loading" aria-busy="true">
          <Spinner label="Opening Learn…" />
        </div>
      }
    >
      <LearnPage {...props} />
    </Suspense>
  );
}
