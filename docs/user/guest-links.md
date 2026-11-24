# Guest links

A guest link gives a teammate a read-only view of one thread in their browser without an account.
They can follow your messages and the agent's replies live.

## Share a thread

Guest links are a beta. Turn on **Settings → Labs → Guest links** for the machine that runs the
thread. They also need [T3 Connect](./remote-access.md): sign in and link that machine, because the
link points at its T3 Connect address. The machine must stay online while the guest uses it.
While the setting is off, every guest link on that machine stops working; links that have not
expired work again when you turn it back on.

1. Right-click the thread in the sidebar and choose **Share with guest**. It is also in the thread
   menu and the command palette. In the mobile app, long-press the thread in the list.
2. Copy the link and send it to one person. It works in one browser and expires after 24 hours.
   Opening it again in that browser takes them back to the thread.

Choose **Stop sharing** to end the link at once. Archiving the thread, creating a new link, or
unlinking the machine from T3 Connect also ends it. You can stop sharing from the mobile app too.

## What the guest sees

The guest sees the thread's recent history and everything after, in the same timeline you see, as
it streams: messages and their files, the agent's replies with the images they show from your
machine, its reasoning, plans, questions, and its work, with command output when they expand a
command. They can view historical guest submissions; unsent submissions appear as
**Not sent**. Historical pending submissions remain readable with their files, while
dismissed submissions retain attachment names only because their files were deleted.
The view excludes diffs and provides no controls for changing the thread
or browsing files on your machine.

Anything the agent read or printed can show, such as a value from a file. Share only threads you
are comfortable showing.
