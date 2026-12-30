import { describe, expect, it } from 'vitest'
import { emails } from '../src/accounts/emails'
import { cleanMeetLink, dublinInstant, irishTime, meetRoom, readBlock } from '../src/consultations/rules'
import { MAX_BODY, messageError } from '../src/messages/messages'

const NOW = new Date('2027-01-01T00:00:00Z')
const block = (date: string, start: string, end: string, now = NOW) => {
  const b = readBlock({ date, start, end }, now)
  return 'error' in b ? b.error : [b.first.toISOString(), b.count]
}

describe('a block of time, typed in Irish time', () => {
  it('becomes 30-minute slots, and minutes left over make none', () => {
    expect(block('2027-02-01', '10:00', '12:00')).toEqual(['2027-02-01T10:00:00.000Z', 4])
    expect(block('2027-07-01', '10:00', '12:00')).toEqual(['2027-07-01T09:00:00.000Z', 4])
    expect(block('2027-02-01', '10:10', '11:39')).toEqual(['2027-02-01T10:10:00.000Z', 2])
    expect(block('2027-02-01', '10:00', '10:30')).toEqual(['2027-02-01T10:00:00.000Z', 1])
    for (const end of ['10:29', '10:00', '09:00']) expect(block('2027-02-01', '10:00', end)).toContain('30 minutes')
  })

  it('is right on the two days the clocks change', () => {
    // 28 March 2027: 00:59 is followed by 02:00.
    expect(block('2027-03-28', '10:00', '12:00')).toEqual(['2027-03-28T09:00:00.000Z', 4])
    expect(block('2027-03-28', '00:30', '02:30')).toEqual(['2027-03-28T00:30:00.000Z', 2]) // one real hour
    // 31 October 2027: the hour from 01:00 comes twice.
    expect(block('2027-10-31', '10:00', '12:00')).toEqual(['2027-10-31T10:00:00.000Z', 4])
    expect(block('2027-10-31', '00:30', '02:30')).toEqual(['2027-10-30T23:30:00.000Z', 6]) // three real hours
    // A time no clock shows, or two moments do, is refused, not guessed.
    for (const day of ['2027-03-28', '2027-10-31']) {
      for (const time of ['01:00', '01:59']) expect(dublinInstant(day, time), `${day} ${time}`).toBeNull()
      for (const time of ['00:59', '02:00']) expect(dublinInstant(day, time), `${day} ${time}`).not.toBeNull()
    }
  })

  it('must start in the future', () => {
    const now = new Date('2027-07-01T09:00:00Z') // 10:00 in Dublin
    expect(block('2027-07-01', '10:00', '12:00', now)).toContain('future')
    expect(block('2027-07-01', '09:30', '12:00', now)).toContain('future')
    expect(block('2027-07-01', '10:01', '12:00', now)).toEqual(['2027-07-01T09:01:00.000Z', 3])
  })

  it('refuses what is not a day and a time', () => {
    for (const bad of ['2027-02-30', '2027-13-01', '27-02-01', '+002027-02-01', '', null, 5, {}, ['2027-02-01']]) expect(dublinInstant(bad, '10:00'), JSON.stringify(bad)).toBeNull()
    for (const bad of ['24:00', '25:00', '10:60', '10', '10:00:00', '', null, 5, ['10:00']]) expect(dublinInstant('2027-02-01', bad), JSON.stringify(bad)).toBeNull()
  })
})

it('takes Google Meet links only, without what follows ? or #', () => {
  expect(cleanMeetLink(' https://meet.google.com/abc-defg-hij?authuser=0#x ')).toBe('https://meet.google.com/abc-defg-hij')
  for (const same of ['ABC-defg-HIJ', 'abcdefghij']) expect(cleanMeetLink(`https://meet.google.com/${same}`)).toBe(`https://meet.google.com/${same}`)
  for (const none of ['new', 'landing', 'lookup/team_1', 'lookup/abcdefghij', 'abc-defg-hij/x', 'demo-only-day1', 'abc-d1fg-hij', 'abcd-efg-hij', 'abc-defg-hijk']) expect(cleanMeetLink(`https://meet.google.com/${none}`), none).toBeNull()
  for (const bad of [
    'http://meet.google.com/abc-defg-hij', 'https://meet.google.com', 'https://meet.google.com/', 'https://meet.google.com@evil.test.invalid/abc', 'https://meet.google.com.evil.test.invalid/abc',
    'https://evil.test.invalid/https://meet.google.com/abc', 'https://user:pass@meet.google.com/abc-defg-hij', 'https://meet.google.com:8443/abc-defg-hij', 'https://meet.google.com\\@evil.test.invalid',
    'https://meet.google.com/<script>', 'https://meet.google.com//evil.test.invalid', 'javascript:alert(1)//https://meet.google.com/abc', 'meet.google.com/abc-defg-hij', '', null, 5, ['https://meet.google.com/abc-defg-hij'],
  ]) expect(cleanMeetLink(bad), String(bad)).toBeNull()
})

it('knows one Meet room however its link is typed', () => {
  const room = meetRoom('https://meet.google.com/abc-defg-hij')
  for (const same of ['https://meet.google.com/ABC-defg-HIJ', 'https://meet.google.com/abcdefghij']) expect(meetRoom(same)).toBe(room)
  expect(meetRoom('https://meet.google.com/abc-defg-hik')).not.toBe(room)
})

it('says the time zone in words, winter and summer', () => {
  expect(irishTime('2027-01-28T10:00:00Z')).toBe('Thursday 28 January 2027 at 10:00 Greenwich Mean Time (the time in Dublin)')
  expect(irishTime('2027-07-28T09:00:00Z')).toBe('Wednesday 28 July 2027 at 10:00 Irish Standard Time (the time in Dublin)')
})

it('emails print a hostile name as text', () => {
  for (const { html } of [emails.newMessage('<script>x', 'student'), emails.slotBooked('<script>x', 'noon', 'staff'), emails.bookingCancelled('<script>x', 'noon', 'student'), emails.slotWithdrawn('<script>x', 'noon', 'student'), emails.consultationChanged('<script>x', 'noon')]) {
    expect(html).not.toContain('<script')
  }
})

it('messages: text of 1 to 5,000 characters, no control characters', () => {
  for (const good of ['a', 'two\nlines\r\n\tand a tab', '<script>alert(1)</script>', 'মোহাম্মদ 👩‍🎓', 'x'.repeat(MAX_BODY)]) expect(messageError(good), good.slice(0, 20)).toBeNull()
  for (const bad of ['', ' \n ', 'x'.repeat(MAX_BODY + 1), 'a\u0000b', 'a\u001bb', null, undefined, 5, ['a'], { a: 1 }]) expect(messageError(bad), JSON.stringify(bad)?.slice(0, 20)).toBeTruthy()
})
