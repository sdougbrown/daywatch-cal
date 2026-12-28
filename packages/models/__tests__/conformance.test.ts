import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shiftMonth, updateDateSelection } from '../src/index.js';
import type { DateSelection, DateSelectionAction } from '../src/index.js';

type ShiftMonthFixture = {
  description: string;
  shiftMonth: {
    date: string;
    delta: number;
    expected: string;
  }[];
};

type DateSelectionFixture = {
  description: string;
  dateSelection: {
    config: {
      allowSameDay: boolean;
      resetOnThirdClick: boolean;
      blockedDates: string[];
    };
    steps: {
      action: DateSelectionAction;
      expected: DateSelection;
    }[];
  }[];
};

const fixturesDir = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'conformance',
  'fixtures',
);

function fixtureFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => join(dir, name));
}

const monthShiftFiles = fixtureFiles(join(fixturesDir, 'month_shift'));
const dateSelectionFiles = fixtureFiles(join(fixturesDir, 'date_selection'));

describe('shared calendar model conformance fixtures', () => {
  it('has month_shift fixtures', () => {
    expect(monthShiftFiles.length).toBeGreaterThan(0);
  });

  it('has date_selection fixtures', () => {
    expect(dateSelectionFiles.length).toBeGreaterThan(0);
  });

  for (const file of monthShiftFiles) {
    const fixture = JSON.parse(readFileSync(file, 'utf8')) as ShiftMonthFixture;
    const label = file.slice(fixturesDir.length + 1);

    it(label, () => {
      for (const [index, assertion] of fixture.shiftMonth.entries()) {
        expect(shiftMonth(assertion.date, assertion.delta), `case ${index}`).toBe(
          assertion.expected,
        );
      }
    });
  }

  for (const file of dateSelectionFiles) {
    const fixture = JSON.parse(readFileSync(file, 'utf8')) as DateSelectionFixture;
    const label = file.slice(fixturesDir.length + 1);

    it(label, () => {
      for (const [index, scenario] of fixture.dateSelection.entries()) {
        const { config } = scenario;
        const selectionConfig = {
          allowSameDay: config.allowSameDay,
          resetOnThirdClick: config.resetOnThirdClick,
          isDateSelectable: (date: string) => !config.blockedDates.includes(date),
        };

        let selection: DateSelection = { start: null, end: null, preview: null };
        for (const [stepIndex, step] of scenario.steps.entries()) {
          selection = updateDateSelection(selection, step.action, selectionConfig);
          expect(selection, `case ${index} step ${stepIndex}`).toEqual(step.expected);
        }
      }
    });
  }
});
