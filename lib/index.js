/**
 * Host half of dsh-scroll-tune.
 *
 * The tuning itself lives entirely in the browser bundle (`./client`): there is
 * no host service, no route and no persisted state to own. This half exists so
 * the loader row is a normal Cordis plugin; `apply` deliberately does nothing
 * and never throws, so a broken browser bundle can never take the host down.
 */

/** Loader-visible plugin name; matches the package name. */
export const name = 'dsh-scroll-tune'

/** No host services are required. */
export const inject = []

/** Intentionally empty: all behaviour is installed in the browser. */
export function apply() {}
