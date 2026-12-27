// A passkey in software, for tests. It only needs Web Crypto, so the browser
// tests use it too.

const encoder = new TextEncoder();
const join = (...parts: Uint8Array[]): Uint8Array<ArrayBuffer> =>
  new Uint8Array(parts.flatMap((part) => [...part]));
const sha256 = async (data: Uint8Array<ArrayBuffer>) =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', data));

export const toBase64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');

/** WebAuthn wants DER, Web Crypto gives both halves after each other. */
function toDer(signature: Uint8Array): Uint8Array {
  const integer = (half: Uint8Array) => {
    const start = half.findIndex((byte) => byte !== 0);
    const short = half.slice(start);
    const value = (short[0] as number) >= 0x80 ? [0, ...short] : [...short];
    return [0x02, value.length, ...value];
  };
  const body = [...integer(signature.slice(0, 32)), ...integer(signature.slice(32))];
  return new Uint8Array([0x30, body.length, ...body]);
}

export interface CeremonyOptions {
  /** Where the page that asks for the passkey is. */
  origin?: string;
  /** What the relying party is according to the browser. */
  rpId?: string;
  userVerified?: boolean;
}

export async function createPasskey(origin: string) {
  const { privateKey, publicKey } = (await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const id = crypto.getRandomValues(new Uint8Array(16));
  const point = new Uint8Array((await crypto.subtle.exportKey('raw', publicKey)) as ArrayBuffer);
  // CBOR: { 1: 2, 3: -7, -1: 1, -2: x, -3: y }
  const cose = join(
    new Uint8Array([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]),
    point.slice(1, 33),
    new Uint8Array([0x22, 0x58, 0x20]),
    point.slice(33),
  );

  const clientData = (type: string, challenge: string, from: string) =>
    encoder.encode(JSON.stringify({ type, challenge, origin: from, crossOrigin: false }));
  const authenticatorData = async (
    { rpId = new URL(origin).hostname, userVerified = true }: CeremonyOptions,
    counter: number,
    credential?: Uint8Array,
  ) =>
    join(
      await sha256(encoder.encode(rpId)),
      new Uint8Array([0x01 | (userVerified ? 0x04 : 0) | (credential ? 0x40 : 0)]),
      new Uint8Array([0, 0, 0, counter]),
      credential ?? new Uint8Array(),
    );
  const passkeyId = toBase64Url(id);
  const response = (fields: Record<string, unknown>) => ({
    id: passkeyId,
    rawId: passkeyId,
    type: 'public-key',
    clientExtensionResults: {},
    response: fields,
  });

  return {
    id: passkeyId,
    publicKey: toBase64Url(cose),
    /** PKCS #8, the way the virtual authenticator of Chromium wants it. */
    privateKey: async () =>
      new Uint8Array((await crypto.subtle.exportKey('pkcs8', privateKey)) as ArrayBuffer),

    /** Like `navigator.credentials.create()`. */
    async register(options: { challenge: string }, ceremony: CeremonyOptions = {}) {
      const credential = join(new Uint8Array(16), new Uint8Array([0, id.length]), id, cose);
      const data = await authenticatorData(ceremony, 0, credential);
      // CBOR: { fmt: 'none', attStmt: {}, authData: … }
      const attestation = join(
        new Uint8Array([0xa3, 0x63]),
        encoder.encode('fmt'),
        new Uint8Array([0x64]),
        encoder.encode('none'),
        new Uint8Array([0x67]),
        encoder.encode('attStmt'),
        new Uint8Array([0xa0, 0x68]),
        encoder.encode('authData'),
        new Uint8Array([0x58, data.length]),
        data,
      );
      return response({
        clientDataJSON: toBase64Url(
          clientData('webauthn.create', options.challenge, ceremony.origin ?? origin),
        ),
        attestationObject: toBase64Url(attestation),
        transports: ['internal'],
      });
    },

    /** Like `navigator.credentials.get()`. */
    async sign(options: { challenge: string }, ceremony: CeremonyOptions = {}, counter = 0) {
      const data = await authenticatorData(ceremony, counter);
      const client = clientData('webauthn.get', options.challenge, ceremony.origin ?? origin);
      const signature = await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        privateKey,
        join(data, await sha256(client)),
      );
      return response({
        clientDataJSON: toBase64Url(client),
        authenticatorData: toBase64Url(data),
        signature: toBase64Url(toDer(new Uint8Array(signature))),
      });
    },
  };
}

export type Passkey = Awaited<ReturnType<typeof createPasskey>>;
