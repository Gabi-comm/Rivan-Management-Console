import { InfoLink } from "./InfoLink";

/** Page title with an Info link that opens the help panel. */
export function PageInfo({ title, topic }: { title: string; topic: string }) {
  return (
    <div className="mb-5 flex items-center">
      <h1 className="text-2xl font-bold">{title}</h1>
      <InfoLink topic={topic} />
    </div>
  );
}
