import type { CheckDef } from '../schemas/checkDef.js'
import type { Cv } from '../schemas/modelOutput.js'

export interface CheckResult {
  ruleKey: string
  result: 'pass' | 'tip' | 'flagged'
  detail: string
}

// The CV as plain text, one line per field, which is what absent, present and max_words read.
export function renderCvText(cv: Cv): string {
  const lines = [cv.header.name, cv.header.headline, ...cv.header.contactLines]
  for (const section of cv.sections) {
    lines.push(section.heading, section.text)
    for (const entry of section.entries) {
      lines.push([entry.dates, entry.title, entry.organisation, entry.location].filter(Boolean).join(', '))
      lines.push(...entry.lines)
    }
  }
  return lines.filter(Boolean).join('\n')
}

function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length
}

export function runCheck(ruleKey: string, check: CheckDef, cv: Cv): CheckResult {
  const pass = (detail: string): CheckResult => ({ ruleKey, result: 'pass', detail })
  const flag = (detail: string): CheckResult => ({ ruleKey, result: 'flagged', detail })
  switch (check.type) {
    case 'absent': {
      const match = renderCvText(cv).match(new RegExp(check.pattern, check.flags))
      return match ? flag(`Found "${match[0]}"`) : pass('Not found')
    }
    case 'present': {
      const match = renderCvText(cv).match(new RegExp(check.pattern, check.flags))
      return match ? pass(`Found "${match[0]}"`) : flag('Expected text not found')
    }
    case 'max_words': {
      const words = countWords(renderCvText(cv))
      const detail = `${words} words (limit ${check.max})`
      return words <= check.max ? pass(detail) : flag(detail)
    }
    case 'all_dates_match': {
      const allowed = [check.pattern, ...check.allow]
      const dates = cv.sections.flatMap((section) => section.entries.map((entry) => entry.dates.trim())).filter(Boolean)
      const matches = (value: string, patterns: string[]) =>
        value.split(/\s*[–-]\s*/).every((part) => patterns.some((pattern) => new RegExp(pattern).test(part.trim())))
      const quote = (values: string[]) => values.map((d) => `"${d}"`).join(', ')
      const failing = dates.filter((value) => !matches(value, allowed))
      if (failing.length === 0) return pass(dates.length > 0 ? `All ${dates.length} dates match` : 'No dated entries')
      const wrong = failing.filter((value) => !matches(value, check.yearOnly ? [...allowed, check.yearOnly] : allowed))
      const monthless = failing.filter((value) => !wrong.includes(value))
      const details = [
        wrong.length > 0 && `Dates not in the expected format: ${quote(wrong)}`,
        monthless.length > 0 && `Add months if you know them: ${quote(monthless)}`,
      ].filter(Boolean)
      return { ruleKey, result: wrong.length > 0 ? 'flagged' : 'tip', detail: details.join('. ') }
    }
  }
}

export function runChecks(norms: { key: string; checkDef: CheckDef | null }[], cv: Cv): CheckResult[] {
  return norms.flatMap((norm) => (norm.checkDef ? [runCheck(norm.key, norm.checkDef, cv)] : []))
}
