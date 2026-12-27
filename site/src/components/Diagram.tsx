import type { DiagramAsset } from "../content/types";
import { ThemedImage } from "./primitives";

/** A diagram at its natural size, scaled down where the screen is narrower. */
export function Diagram({ diagram }: { diagram: DiagramAsset }) {
  return (
    <div className="mx-auto mt-14 w-fit max-w-full rounded-[20px] border border-border-subtle bg-card p-2 sm:p-8">
      <ThemedImage image={diagram.image} className="h-auto max-w-full" />
    </div>
  );
}
