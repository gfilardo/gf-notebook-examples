import crypto from 'node:crypto';
import { isoCBOR, isoBase64URL } from '@simplewebauthn/server/helpers';

// Real P-256 ECDSA WebAuthn software authenticator for automated Node.js tests.
// Produces genuine CBOR attestation objects and DER ECDSA signatures verified by @simplewebauthn/server.
export function createVirtualAuthenticator({
  rpID = 'localhost',
  origin = 'http://localhost:3000',
  userVerified = true
} = {}) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const credIdBytes = crypto.randomBytes(32);
  const credentialId = isoBase64URL.fromBuffer(new Uint8Array(credIdBytes));
  let counter = 0;

  const jwk = publicKey.export({ format: 'jwk' });
  const x = isoBase64URL.toBuffer(jwk.x);
  const y = isoBase64URL.toBuffer(jwk.y);
  const cosePublicKey = isoCBOR.encode(new Map([
    [1, 2],   // kty: EC2
    [3, -7],  // alg: ES256 (ECDSA w/ SHA-256)
    [-1, 1],  // crv: P-256
    [-2, x],
    [-3, y]
  ]));

  return {
    credentialId,
    async startRegistration({ optionsJSON, origin: customOrigin = origin }) {
      const rpIdHash = crypto.createHash('sha256').update(optionsJSON.rp?.id ?? rpID, 'utf8').digest();
      const flags = Buffer.from([(0x01) | (userVerified ? 0x04 : 0x00) | 0x40]); // UP=1, UV=0/1, AT=1
      const signCount = Buffer.alloc(4);
      signCount.writeUInt32BE(counter, 0);
      const aaguid = Buffer.alloc(16, 0);
      const credIdLen = Buffer.alloc(2);
      credIdLen.writeUInt16BE(credIdBytes.length, 0);

      const authData = Buffer.concat([
        rpIdHash,
        flags,
        signCount,
        aaguid,
        credIdLen,
        credIdBytes,
        Buffer.from(cosePublicKey)
      ]);

      const attestationObject = isoCBOR.encode(new Map([
        ['fmt', 'none'],
        ['attStmt', new Map()],
        ['authData', new Uint8Array(authData)]
      ]));

      const clientDataBytes = Buffer.from(JSON.stringify({
        type: 'webauthn.create',
        challenge: optionsJSON.challenge,
        origin: customOrigin
      }), 'utf8');

      return {
        id: credentialId,
        rawId: credentialId,
        type: 'public-key',
        response: {
          attestationObject: isoBase64URL.fromBuffer(attestationObject),
          clientDataJSON: isoBase64URL.fromBuffer(new Uint8Array(clientDataBytes)),
          transports: ['internal']
        },
        clientExtensionResults: {}
      };
    },
    async startAuthentication({ optionsJSON, origin: customOrigin = origin, uv = userVerified }) {
      counter += 1;
      const rpIdHash = crypto.createHash('sha256').update(optionsJSON.rpId ?? rpID, 'utf8').digest();
      const flags = Buffer.from([(0x01) | (uv ? 0x04 : 0x00)]); // UP=1, UV=0/1
      const signCount = Buffer.alloc(4);
      signCount.writeUInt32BE(counter, 0);

      const authenticatorData = Buffer.concat([rpIdHash, flags, signCount]);
      const clientDataBytes = Buffer.from(JSON.stringify({
        type: 'webauthn.get',
        challenge: optionsJSON.challenge,
        origin: customOrigin
      }), 'utf8');
      const clientDataHash = crypto.createHash('sha256').update(clientDataBytes).digest();
      const signedData = Buffer.concat([authenticatorData, clientDataHash]);
      const signature = crypto.sign('sha256', signedData, privateKey);

      return {
        id: credentialId,
        rawId: credentialId,
        type: 'public-key',
        response: {
          authenticatorData: isoBase64URL.fromBuffer(new Uint8Array(authenticatorData)),
          clientDataJSON: isoBase64URL.fromBuffer(new Uint8Array(clientDataBytes)),
          signature: isoBase64URL.fromBuffer(new Uint8Array(signature))
        },
        clientExtensionResults: {}
      };
    }
  };
}
