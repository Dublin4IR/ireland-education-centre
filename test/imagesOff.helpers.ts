import { rmSync } from 'node:fs'
import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { staffBrowser } from './applications.helpers'
import { asked, imageRequests, images } from './fakeImages'
import { payloadInstance } from './helpers'
import { add, ask, askJson, db, EDITS, form, notCached, onDisk, open, png, replace, word } from './images.helpers'

// What `off` means, for each way to get there. The file that calls this sets the settings before anything of src loads.
export const offTests = () => {
  let payload: Payload
  beforeAll(async () => {
    payload = await payloadInstance()
    payload.logger.level = 'silent'
  })
  afterAll(async () => {
    await payload.destroy()
    rmSync(process.env.MEDIA_DIR!, { recursive: true, force: true })
  })

  it('S4 off: uploading and replacing answer 503 and say why, nothing is kept anywhere, and the alt text can still be changed', async () => {
    const [editor, admin] = [await staffBrowser(payload, 'editor'), await staffBrowser(payload, 'admin')]
    const sql = db(payload)
    const [name, alt] = [word(), word()]
    // As if left from a time when storage was set up.
    const [{ id }] = await sql.q(`INSERT INTO media (alt, filename, url, mime_type, filesize) VALUES ('Old', $1, $2, 'image/png', 70) RETURNING id`, [`${name}.png`, `/api/media/file/${name}.png`])
    const count = (await sql.all()).length
    imageRequests.length = 0
    const data = await png()
    for (const who of [editor, admin]) {
      for (const res of [await add(who, { data }, { alt }), await replace(who, id, { data }), await add(who, { data }, { alt }, '?select[alt]=true')]) {
        expect(res.status).toBe(503)
        expect(JSON.stringify(res.json.errors)).toMatch(/not set up/)
      }
      expect([400, 503]).toContain((await ask(who, 'PATCH', `/media?where[id][equals]=${id}`, form({ alt }, { data }))).status) // both reasons hold
      expect([400, 404]).toContain((await askJson(who, 'POST', `/media/${id}/duplicate`, {})).status)
      // A receipt in place of a file, as the browser upload of student documents sends it.
      const f = new FormData()
      f.append('file', JSON.stringify({ filename: 'a.png', mimeType: 'image/png', size: 70, clientUploadContext: { signedReceipt: 'e30.e30' } }))
      f.append('_payload', JSON.stringify({ alt }))
      expect((await ask(who, 'POST', '/media', f)).status).toBeGreaterThanOrEqual(400)
    }
    expect(await sql.byAlt(alt)).toEqual([])
    expect((await sql.all()).length).toBe(count)
    expect((await sql.row(id)).filename).toBe(`${name}.png`)

    for (const send of [() => askJson(editor, 'PATCH', `/media/${id}`, { alt: 'New' }), () => ask(editor, 'PATCH', `/media/${id}`, form({ alt: 'Newer' }))]) expect((await send()).status).toBe(200)
    expect(await sql.row(id)).toMatchObject({ alt: 'Newer', filename: `${name}.png` })
    // An edit in the address is not a way round it (S7).
    for (const query of EDITS) {
      expect((await askJson(editor, 'PATCH', `/media/${id}?${query}`, { alt: 'Newer' })).status).toBeLessThan(500)
      expect(await sql.row(id)).toMatchObject({ alt: 'Newer', filename: `${name}.png` })
    }
    const res = await open(`${name}.png`)
    expect(res.status).toBeGreaterThanOrEqual(400)
    notCached(res)
    expect(asked()).toEqual([])
    expect(images.size).toBe(0)
    expect(onDisk()).toEqual([])
  })

  it('S4 off: nobody else gets further than before', async () => {
    const data = await png()
    for (const who of [null, await staffBrowser(payload, 'adviser')]) expect((await add(who, { data })).status).toBeGreaterThanOrEqual(400)
    expect(asked()).toEqual([])
    expect(onDisk()).toEqual([])
  })
}
