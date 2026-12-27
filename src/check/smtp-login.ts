import { createTransport } from "nodemailer";
import type { CHECK_KIND } from "../constants.ts";
import {
  accepted,
  CHECK_TIMEOUT_MS,
  type Checker,
  reachableHost,
  refused,
  unreachable,
} from "./checker.ts";

const PORT = { secure: 465, submission: 587 } as const;
/** https://nodemailer.com/errors */
const REFUSED_LOGIN = "EAUTH";
const NO_TLS = "ETLS";
/** In the list of servers that may be used without TLS. */
const ANY_HOST = "true";

const codeOf = (error: unknown) =>
  error instanceof Error && "code" in error ? error.code : null;

/** Null when a `%` in it stands for nothing. */
function loginIn({ username, password }: URL) {
  try {
    return {
      user: decodeURIComponent(username),
      pass: decodeURIComponent(password),
    };
  } catch {
    return null;
  }
}

/** Signs in and leaves, without a message. */
export const checkSmtpLogin: Checker<typeof CHECK_KIND.smtpLogin> = async ({
  url,
  plaintextHosts,
}) => {
  const address = new URL(url);
  const { protocol, hostname, host, port, username } = address;
  const login = loginIn(address);
  if (login === null) {
    return refused(
      "The login in the address holds a % that must be written as %25",
    );
  }
  const isSecure = protocol === "smtps:";
  const mayBePlain = plaintextHosts
    .split(",")
    .some((each) => [ANY_HOST, hostname].includes(each.trim()));
  const transport = createTransport({
    host: reachableHost(hostname),
    port: Number(port) || (isSecure ? PORT.secure : PORT.submission),
    secure: isSecure,
    requireTLS: !isSecure && !mayBePlain,
    auth: username ? login : undefined,
    connectionTimeout: CHECK_TIMEOUT_MS,
    greetingTimeout: CHECK_TIMEOUT_MS,
    socketTimeout: CHECK_TIMEOUT_MS,
  });
  try {
    await transport.verify();
    return accepted(
      username
        ? `${host} accepts the login`
        : `${host} answers. The address holds no login to try`,
    );
  } catch (error) {
    const code = codeOf(error);
    if (code === REFUSED_LOGIN) return refused(`${host} refuses this login`);
    if (code === NO_TLS) {
      return refused(
        `${host} has no secure connection that can be trusted, and the login would be sent over it`,
      );
    }
    return unreachable(`${host} could not be reached`);
  } finally {
    transport.close();
  }
};
