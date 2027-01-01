import type { Metadata } from "next";

export const metadata: Metadata = { title: "Privacy and data · FBBSim" };

/**
 * What the site keeps about a visitor, and who it is not (2027-01-01, for opening to the
 * public). Every line is a claim about the code: anything that adds a cookie, a log, an
 * outside service or an account has to change this page too.
 */
export default function Page() {
  return (
    <>
      <h1>Privacy and Data</h1>
      <p>
        FBBSim is an independent project. It is not affiliated with, endorsed by or sponsored by the NBA, ESPN,
        Yahoo or Sleeper.
      </p>
      <h2>What&apos;s saved in your browser</h2>
      <ul>
        <li>The league and team you picked.</li>
        <li>Your settings, protected players and weekly plans.</li>
      </ul>
      <p>Clearing this site&apos;s data in your browser deletes them.</p>
      <h2>What goes elsewhere</h2>
      <ul>
        <li>A league link or username you search is sent to Sleeper or ESPN to find the league. League data is kept for a short time so pages load faster.</li>
        <li>Only ESPN leagues that are open to the public can be loaded. FBBSim never asks for your ESPN login.</li>
        <li>Vercel hosts the site and sees each request, including your IP address.</li>
        <li>Claude connections are counted by a scrambled copy of the IP address, to limit use.</li>
      </ul>
      <p>There are no visitor accounts, ads or tracking cookies, and nothing is sold.</p>
    </>
  );
}
