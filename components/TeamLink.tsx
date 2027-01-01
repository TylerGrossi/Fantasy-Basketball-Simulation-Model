import Link from "next/link";

/**
 * A fantasy team's name, linked to its Team Card (`/team?id=`).
 *
 * The team counterpart of PlayerLink: one place for the URL shape, and the same `.plink`
 * styling - inherits its colour inside dense tables and only reveals itself on hover.
 * Not preloaded: a table of fifty names would be fifty requests on every view, and the free
 * plan counts them (2027-01-01). The menus still are.
 *
 * A server component, so it works from both server and client components.
 */
export default function TeamLink({
  id,
  name,
  className = "",
}: {
  id: number;
  name: string;
  className?: string;
}) {
  return (
    <Link
      href={`/team?id=${id}`}
      prefetch={false}
      className={`plink ${className}`.trim()}
      title={`${name} — team card`}
    >
      {name}
    </Link>
  );
}
