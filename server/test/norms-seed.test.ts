import { afterAll, describe, expect, it } from 'vitest'
import { db } from '../src/db.js'
import { checkDefSchema, type CheckDef } from '../src/schemas/checkDef.js'
import type { Cv } from '../src/schemas/modelOutput.js'
import { runCheck } from '../src/services/checks.js'

afterAll(async () => {
  await db.destroy()
})

describe('norms seed', () => {
  it('seeds the rules for every country', async () => {
    const rows = await db('norms')
      .select('country_code')
      .count('* as count')
      .groupBy('country_code')
      .orderBy('country_code')
    expect(rows).toEqual([
      { country_code: 'DE', count: '37' },
      { country_code: 'EU', count: '33' },
      { country_code: 'GB', count: '39' },
      { country_code: 'IL', count: '35' },
      { country_code: 'US', count: '41' },
    ])
  })

  it.each([
    ['US', 'national_id', 'Israeli ID'],
    ['GB', 'id_numbers', 'Israeli ID'],
    ['DE', 'national_id', 'Israeli ID'],
    ['EU', 'national_id', 'Israeli ID'],
    ['GB', 'immigration_year', 'aliyah'],
    ['DE', 'immigration_year', 'aliyah'],
    ['EU', 'immigration_year', 'aliyah'],
    ['GB', 'marital_status_gender', 'children'],
    ['DE', 'profile', 'Objective'],
    ['EU', 'hobbies', 'hobby'],
    ['EU', 'headline_about_me', '[Job applied for]'],
    ['US', 'headline', 'job title'],
    ['GB', 'headline', 'job title'],
    ['US', 'skills', 'Skills section'],
    ['GB', 'skills', 'Skills section'],
    ['US', 'currency', 'USD'],
    ['IL', 'signature', 'signature'],
  ])('%s has a %s rule that covers "%s"', async (code, key, text) => {
    const row: { rule: string } | undefined = await db('norms').where({ country_code: code, key }).first('rule')
    expect(row?.rule).toContain(text)
  })

  it('gives reasons that fit every change their rule covers', async () => {
    const why = async (code: string, key: string) =>
      (await db('norms').where({ country_code: code, key }).first('why', 'rule')) as { why: string; rule: string }
    expect((await why('GB', 'personal_other')).rule).not.toContain('children')
    expect((await why('US', 'spelling')).why).not.toContain('shekel')
    expect((await why('US', 'spelling')).rule).not.toContain('USD')
  })

  it.each([
    ['DE', 'application_package', 'Lebenslauf'],
    ['DE', 'personal_data_block', 'country code'],
    ['DE', 'application_language', 'in English'],
    ['EU', 'document_name', 'Curriculum Vitae'],
    ['EU', 'personal_information', 'city and country'],
    ['EU', 'application_language', 'in English'],
    ['IL', 'references', 'referees later'],
    ['IL', 'education', 'only the degree'],
    ['IL', 'language_levels', 'own section'],
    ['US', 'contact_details', 'country code'],
    ['US', 'date_format', 'month-and-year'],
    ['GB', 'date_format', 'One date style'],
    ['GB', 'references', 'optional'],
    ['US', 'spelling', 'one style'],
  ])('the reason for %s %s explains "%s"', async (code, key, text) => {
    const row: { why: string } | undefined = await db('norms').where({ country_code: code, key }).first('why')
    expect(row?.why).toContain(text)
  })

  it.each(['national_id', 'paper_size', 'spelling'])('the US %s rule has a source', async (key) => {
    const row: { sources: string[] } = await db('norms').where({ country_code: 'US', key }).first('sources')
    expect(row.sources.length).toBeGreaterThan(0)
  })

  it('marks every rule without a source as unverified', async () => {
    const rows = await db('norms').where({ status: 'confirmed' }).whereRaw('cardinality(sources) = 0').select('country_code', 'key')
    expect(rows).toEqual([])
  })

  it('every check_def parses against the four check types', async () => {
    const rows: { country_code: string; key: string; check_def: unknown }[] = await db('norms')
      .whereNotNull('check_def')
      .select('country_code', 'key', 'check_def')
    expect(rows).toHaveLength(31)
    const failures = rows
      .filter((row) => !checkDefSchema.safeParse(row.check_def).success)
      .map((row) => `${row.country_code}:${row.key}`)
    expect(failures).toEqual([])
  })

  it('the German language-level check flags a percentage level but not a percentage elsewhere', async () => {
    const row: { check_def: CheckDef } = await db('norms')
      .where({ country_code: 'DE', key: 'language_levels' })
      .first('check_def')
    const cvWith = (bullet: string, language: string): Cv => ({
      header: { name: 'Dana Example', headline: '', contactLines: [] },
      sections: [
        { kind: 'experience', heading: 'Experience', text: '', entries: [{ dates: '', title: '', organisation: '', location: '', lines: [bullet] }] },
        { kind: 'languages', heading: 'Languages', text: language, entries: [] },
      ],
    })

    expect(runCheck('language_levels', row.check_def, cvWith('Cut idle hours by about 20%', 'English – good')).result).toBe('pass')
    expect(runCheck('language_levels', row.check_def, cvWith('Cut idle hours by 20%', 'English – 90%')).result).toBe('flagged')
    expect(runCheck('language_levels', row.check_def, cvWith('Cut idle hours', 'English ★★★★☆')).result).toBe('flagged')
  })

  it.each(['US', 'GB'])('the %s date check accepts Mon YYYY with Present, gives a tip for missing months and flags other formats', async (code) => {
    const row: { check_def: CheckDef } = await db('norms')
      .where({ country_code: code, key: 'date_format' })
      .first('check_def')
    const cvWith = (dates: string[]): Cv => ({
      header: { name: 'Dana Example', headline: '', contactLines: [] },
      sections: [
        {
          kind: 'experience',
          heading: 'Experience',
          text: '',
          entries: dates.map((value) => ({ dates: value, title: '', organisation: '', location: '', lines: [] })),
        },
      ],
    })

    expect(row.check_def.type).toBe('all_dates_match')
    expect(runCheck('date_format', row.check_def, cvWith(['Mar 2021 – Aug 2024', 'Sep 2024 – Present'])).result).toBe('pass')
    expect(runCheck('date_format', row.check_def, cvWith(['2021 – 2024', '[Mon] 2021 – Present'])).result).toBe('tip')
    expect(runCheck('date_format', row.check_def, cvWith(['03/2021 – 08/2024'])).result).toBe('flagged')
    expect(runCheck('date_format', row.check_def, cvWith(['Mar 2021 – Aug 2024', '2019'])).result).toBe('tip')
  })

  it.each([
    ['03/2021 – 08/2024', 'pass'],
    ['since 09/2024', 'pass'],
    ['2021 – 2024', 'tip'],
    ['since 2024', 'tip'],
    ['[MM]/2018 – [MM]/2021', 'tip'],
    ['since [MM]/2021', 'tip'],
    ['Mar 2021 – Aug 2024', 'flagged'],
    ['2021 – Present', 'flagged'],
  ])('the German date check on "%s" is %s', async (dates, expected) => {
    const row: { check_def: CheckDef } = await db('norms').where({ country_code: 'DE', key: 'date_format' }).first('check_def')
    const cv: Cv = {
      header: { name: 'Dana Example', headline: '', contactLines: [] },
      sections: [{ kind: 'experience', heading: 'Experience', text: '', entries: [{ dates, title: '', organisation: '', location: '', lines: [] }] }],
    }
    expect(runCheck('date_format', row.check_def, cv).result).toBe(expected)
  })

  const personalCv = (lines: string[]): Cv => ({
    header: { name: 'Dana Example', headline: '', contactLines: ['dana@example.com'] },
    sections: [{ kind: 'personal_details', heading: 'Personal', text: '', entries: [{ dates: '', title: '', organisation: '', location: '', lines }] }],
  })
  const statusRows = [
    ['US', 'personal_status'],
    ['GB', 'marital_status_gender'],
    ['DE', 'marital_status'],
    ['IL', 'marital_status'],
    ['EU', 'sensitive_data'],
  ]
  const statusLines = [
    ['Marital status: single', 'flagged'],
    ['Family status: married', 'flagged'],
    ['Married, 2 children', 'flagged'],
    ['Single, no children', 'flagged'],
    ['Personal: born 1990, married, two children', 'flagged'],
    ['Divorced', 'flagged'],
    ['Married with 3 children', 'flagged'],
    ['Built the scoring step as a single Claude call', 'pass'],
    ['Wrote a single quiz pack for each course', 'pass'],
    ['Skills: Single sign-on, React', 'pass'],
    ['Single-page app with offline sync', 'pass'],
    ["Led a children's education app to 50k users", 'pass'],
    ['Taught 30 children in an after-school coding club', 'pass'],
  ]

  it.each(statusRows.flatMap(([code, key]) => statusLines.map(([line, expected]) => [code, key, line, expected])))(
    'the %s %s check on "%s" is %s',
    async (code, key, line, expected) => {
      const row: { check_def: CheckDef } = await db('norms').where({ country_code: code, key }).first('check_def')
      expect(runCheck(key, row.check_def, personalCv([line])).result).toBe(expected)
    },
  )

  it.each([
    ['US', 'personal_status'],
    ['IL', 'marital_status'],
  ])('the %s %s check also flags children without a marital status', async (code, key) => {
    const row: { check_def: CheckDef } = await db('norms').where({ country_code: code, key }).first('check_def')
    for (const line of ['Children: 2', '2 children', 'Father of two', 'Hobbies: hiking; 3 kids']) {
      expect(runCheck(key, row.check_def, personalCv([line])).result, line).toBe('flagged')
    }
  })

  it('seeds the EU checks: 900 words, marital status absent and a CEFR level present', async () => {
    const rows: { key: string; check_def: CheckDef }[] = await db('norms')
      .where({ country_code: 'EU' })
      .whereNotNull('check_def')
      .select('key', 'check_def')
      .orderBy('key')
    expect(rows.map((row) => [row.key, row.check_def.type])).toEqual([
      ['language_grid', 'present'],
      ['length_pages', 'max_words'],
      ['military_jargon', 'absent'],
      ['sensitive_data', 'absent'],
    ])
    expect(rows.find((row) => row.key === 'length_pages')?.check_def).toEqual({ type: 'max_words', max: 900 })
  })

  it('the EU language check passes a CEFR level and flags a CV without one', async () => {
    const row: { check_def: CheckDef } = await db('norms')
      .where({ country_code: 'EU', key: 'language_grid' })
      .first('check_def')
    const cvWith = (language: string): Cv => ({
      header: { name: 'Dana Example', headline: '', contactLines: [] },
      sections: [{ kind: 'languages', heading: 'Language skills', text: language, entries: [] }],
    })

    expect(runCheck('language_grid', row.check_def, cvWith('Hebrew – mother tongue; English – C1')).result).toBe('pass')
    expect(runCheck('language_grid', row.check_def, cvWith('Hebrew – mother tongue; English – fluent')).result).toBe('flagged')
  })

  it('seeds the EU fit note with its why and sources from the research, and the German army placement', async () => {
    const rows: { key: string; why: string; sources: string[] }[] = await db('norms')
      .where({ country_code: 'EU' })
      .whereIn('key', ['europass_fit', 'military_placement_eu', 'military_placement', 'military_placement_de', 'us_veteran_status'])
      .select('key', 'why', 'sources')
    expect(rows.map((row) => row.key).sort()).toEqual(['europass_fit', 'military_placement_eu'])
    const fit = rows.find((row) => row.key === 'europass_fit')!
    for (const country of ['Austria', 'Bulgaria', 'Malta', 'Romania', 'Sweden', 'Netherlands', 'German', 'Ukraine']) {
      expect(fit.why).toContain(country)
    }
    expect(fit.sources).toContain(
      'https://eures.europa.eu/living-and-working/living-and-working-conditions/living-and-working-conditions-netherlands_en',
    )
    expect(fit.sources.every((source) => URL.canParse(source))).toBe(true)
  })

  it('rejects an unknown check type and an invalid pattern', () => {
    expect(checkDefSchema.safeParse({ type: 'min_words', max: 10 }).success).toBe(false)
    expect(checkDefSchema.safeParse({ type: 'absent', pattern: '(' }).success).toBe(false)
  })
})
