import { createHash, createHmac } from "node:crypto";
import { SignatureV4 } from "@smithy/signature-v4";
import type { Checksum, SourceData } from "@smithy/types";
import type { CHECK_KIND } from "../constants.ts";
import {
  accepted,
  CHECK_TIMEOUT_MS,
  type Checker,
  type Outcome,
  reachableHost,
  refused,
  unreachable,
  unsure,
} from "./checker.ts";

const bytesOf = (data: SourceData): Uint8Array => {
  if (typeof data === "string") return Buffer.from(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return new Uint8Array(data);
};

class Sha256 implements Checksum {
  private hash;

  constructor(private readonly key?: SourceData) {
    this.hash = this.start();
  }

  private start() {
    return this.key === undefined
      ? createHash("sha256")
      : createHmac("sha256", bytesOf(this.key));
  }

  update(data: Uint8Array): void {
    this.hash.update(bytesOf(data));
  }

  async digest(): Promise<Uint8Array> {
    return this.hash.digest();
  }

  reset(): void {
    this.hash = this.start();
  }
}

/** https://docs.aws.amazon.com/AmazonS3/latest/API/ErrorResponses.html */
function outcomeOf(status: number, code: string, host: string): Outcome {
  switch (code) {
    case "InvalidAccessKeyId":
      return refused(`${host} does not know this access key`);
    case "SignatureDoesNotMatch":
      return refused(`${host} refuses the secret of this access key`);
    case "NoSuchBucket":
      return refused(`${host} has no bucket of that name. Make it first`);
    case "InvalidBucketName":
      return refused(`${host} says no bucket can have that name`);
    case "PermanentRedirect":
    case "AuthorizationHeaderMalformed":
      return refused(`${host} has the bucket in another region`);
    case "RequestTimeTooSkewed":
      return refused(`The clock of this machine is wrong, so ${host} refuses`);
    case "AccessDenied":
      return unsure(
        `${host} answers, and does not let this key list the bucket. Whether it may read and write shows at the first file`,
      );
    default:
      return status === 401 || status === 403
        ? refused(`${host} refuses these keys`)
        : unreachable(`${host} answered ${status}`);
  }
}

/** Lists one name of the bucket, which changes nothing: https://docs.aws.amazon.com/AmazonS3/latest/API/API_ListObjectsV2.html */
export const checkS3: Checker<typeof CHECK_KIND.s3> = async (check) => {
  const { endpoint, region, bucket, accessKeyId, secretAccessKey } = check;
  if (endpoint === "") return refused("The S3 server has no address");
  const url = new URL(endpoint);
  const { host } = url;
  url.hostname = reachableHost(url.hostname);
  if (check.pathStyle === "true") {
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/${bucket}`;
  } else {
    url.hostname = `${bucket}.${url.hostname}`;
  }
  const query = { "list-type": "2", "max-keys": "1" };
  const signer = new SignatureV4({
    service: "s3",
    region,
    credentials: { accessKeyId, secretAccessKey },
    sha256: Sha256,
    uriEscapePath: false,
  });
  try {
    const { headers } = await signer.sign({
      method: "GET",
      protocol: url.protocol,
      hostname: url.hostname,
      path: url.pathname,
      query,
      headers: { host: url.host },
    });
    url.search = new URLSearchParams(query).toString();
    const response = await fetch(url, {
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    const text = await response.text();
    if (response.ok) return accepted(`${host} lets these keys read the bucket`);
    const [, code = ""] = /<Code>(\w+)<\/Code>/.exec(text) ?? [];
    return outcomeOf(response.status, code, host);
  } catch {
    return unreachable(`${host} could not be reached`);
  }
};
