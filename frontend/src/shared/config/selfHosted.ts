/**
 * Self-hosted mode (VITE_SELF_HOSTED=true): the instance belongs to one clan, so there is
 * no trial, no subscription and no billing UI. Servers never count as expired, the marketing
 * landing page gives way to a plain sign-in page, and the SaaS legal pages are not shown.
 */
export const SELF_HOSTED = import.meta.env.VITE_SELF_HOSTED === "true";

/** The site's name in the header, the browser tab and the installed app (VITE_SITE_NAME). */
export const SITE_NAME: string = import.meta.env.VITE_SITE_NAME || "RaidScout";

/**
 * Link to the instance's source code at the bottom of the pages (VITE_SOURCE_URL). Without it the
 * site shows no such link; the AGPL asks a modified version run as a site to offer its source.
 */
export const SOURCE_URL: string = (import.meta.env.VITE_SOURCE_URL || "").trim();
