// WXBizMsgCrypt for WeCom callbacks (微信客服 kf + 自建应用通用):
// AES-256-CBC, key = base64(EncodingAESKey + '='), IV = key[0..16],
// PKCS7 padding with 32-byte blocks, plaintext layout:
// 16B random + 4B big-endian length + message + receiveId (corpId).
// Signature: sha1 of sorted [token, timestamp, nonce, encrypt].
// Implemented from the published algorithm; no third-party code.

import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto'

export function wxSignature(token, timestamp, nonce, encrypt) {
  return createHash('sha1').update([token, timestamp, nonce, encrypt].sort().join('')).digest('hex')
}

function pkcs7Pad(buf, block = 32) {
  const pad = block - (buf.length % block)
  return Buffer.concat([buf, Buffer.alloc(pad, pad)])
}

function pkcs7Unpad(buf) {
  const pad = buf[buf.length - 1]
  if (!pad || pad > 32 || pad > buf.length) throw new Error('xyx kf: bad pkcs7 padding')
  return buf.subarray(0, buf.length - pad)
}

export function createWxCrypt({ token, encodingAesKey, receiveId }) {
  if (!token || !encodingAesKey) throw new Error('xyx kf: token/encodingAesKey required')
  const key = Buffer.from(`${encodingAesKey}=`, 'base64')
  if (key.length !== 32) throw new Error('xyx kf: EncodingAESKey must decode to 32 bytes')
  const iv = key.subarray(0, 16)

  function decrypt(encryptB64) {
    const decipher = createDecipheriv('aes-256-cbc', key, iv)
    decipher.setAutoPadding(false)
    const plain = pkcs7Unpad(Buffer.concat([
      decipher.update(Buffer.from(encryptB64, 'base64')),
      decipher.final(),
    ]))
    const len = plain.readUInt32BE(16)
    const message = plain.subarray(20, 20 + len).toString('utf8')
    const fromReceiveId = plain.subarray(20 + len).toString('utf8')
    if (receiveId && fromReceiveId !== receiveId) {
      throw new Error('xyx kf: receiveId (corpId) mismatch in callback')
    }
    return message
  }

  function encrypt(message) {
    const msg = Buffer.from(message, 'utf8')
    const len = Buffer.alloc(4)
    len.writeUInt32BE(msg.length)
    const plain = pkcs7Pad(Buffer.concat([randomBytes(16), len, msg, Buffer.from(receiveId ?? '', 'utf8')]))
    const cipher = createCipheriv('aes-256-cbc', key, iv)
    cipher.setAutoPadding(false)
    return Buffer.concat([cipher.update(plain), cipher.final()]).toString('base64')
  }

  function verify(signature, timestamp, nonce, encrypt) {
    const expected = wxSignature(token, timestamp, nonce, encrypt)
    const a = Buffer.from(String(signature ?? ''))
    const b = Buffer.from(expected)
    return a.length === b.length && timingSafeEqual(a, b)
  }

  // GET URL verification: echostr is the encrypted string; return plaintext.
  function verifyUrl({ msgSignature, timestamp, nonce, echostr }) {
    if (!verify(msgSignature, timestamp, nonce, echostr)) throw new Error('xyx kf: callback signature mismatch')
    return decrypt(echostr)
  }

  // POST callback: body XML carries <Encrypt>; returns decrypted XML.
  function decryptCallback({ msgSignature, timestamp, nonce, bodyXml }) {
    const encrypt = xmlField(bodyXml, 'Encrypt')
    if (!encrypt) throw new Error('xyx kf: callback body has no Encrypt field')
    if (!verify(msgSignature, timestamp, nonce, encrypt)) throw new Error('xyx kf: callback signature mismatch')
    return decrypt(encrypt)
  }

  return { decrypt, encrypt, verify, verifyUrl, decryptCallback }
}

// Minimal field extractor for WeCom callback XML (CDATA or plain).
// Callback XML is flat; a full parser would be a dependency for nothing.
export function xmlField(xml, tag) {
  const m = new RegExp(`<${tag}>(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([\\s\\S]*?))</${tag}>`).exec(String(xml ?? ''))
  return m ? (m[1] ?? m[2] ?? '').trim() : null
}
