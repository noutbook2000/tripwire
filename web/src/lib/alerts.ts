// Push alerts through ntfy (https://ntfy.sh): free, no sign-up, apps for Android and iOS and a
// web app. The keeper posts every event of an owner's guards to the topic tw-<address>
// (keeper/alerts.mjs); this page only links to that topic. ntfy.sh refuses posts from web
// pages, so the keeper's first message for a guard ("drawn") is the test.

export const NTFY = 'https://ntfy.sh';

export const alertTopic = (owner: string) => `tw-${owner}`;

/** The topic in ntfy's web app, where a browser can subscribe and allow notifications. */
export const alertsPage = (owner: string) => `${NTFY}/${alertTopic(owner)}`;

