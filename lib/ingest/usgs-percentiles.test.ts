import { describe, it, expect } from 'vitest';
import { observationNormalsUrl, parseObservationNormals } from './usgs-percentiles';

// Trimmed from a live observationNormals response for USGS-02037500 (2026-11-30).
const entry = (time_of_year: string, values: string[], sample_count = 91) => ({
  time_of_year,
  time_of_year_type: 'day_of_year',
  values,
  percentiles: ['5', '10', '25', '50', '75', '90', '95'],
  sample_count,
  approval_status: 'approved',
  computation: 'percentile',
});

const response = {
  type: 'FeatureCollection',
  features: [{
    type: 'Feature',
    properties: {
      monitoring_location_id: 'USGS-02037500',
      data: [{
        parameter_code: '00060',
        unit_of_measure: 'ft^3/s',
        parent_statistic_id: '00003',
        parent_statistic_name: 'Mean',
        values: [
          entry('01-01', ['1266.0', '1922.0', '3580.0', '5550.0', '9890.0', '22000.0', '37780.0']),
          entry('02-29', ['1500.0', '2000.0', '3000.0', '4000.0', '6000.0', '9000.0', '12000.0'], 23),
          entry('03-01', ['1400.0', '1900.0', '2900.0', '3900.0', '5900.0', '8900.0', '11900.0']),
          entry('11-30', ['875.8', '1166.0', '1780.0', '3950.0', '7270.0', '13780.0', '19800.0']),
        ],
      }],
    },
  }],
  next: null,
};

describe('observationNormalsUrl', () => {
  it('asks the Water Data Statistics API for day-of-year discharge percentiles', () => {
    const url = new URL(observationNormalsUrl('02037500'));
    expect(url.origin + url.pathname).toBe('https://api.waterdata.usgs.gov/statistics/v0/observationNormals');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      monitoring_location_id: 'USGS-02037500',
      parameter_code: '00060',
      normal_type: 'DOY',
      computation_type: 'percentile',
    });
    expect(url.toString()).not.toContain('waterservices.usgs.gov');
  });
});

describe('parseObservationNormals', () => {
  const rows = parseObservationNormals(response);

  it('maps percentiles 10/25/50/75/90 and the sample count onto usgs_percentiles columns', () => {
    expect(rows[0]).toEqual({
      parameter_cd: '00060', month_nu: 1, day_nu: 1, day_of_year: 1,
      p10: 1922, p25: 3580, p50: 5550, p75: 9890, p90: 22000, record_count: 91,
    });
    expect(rows.find((r) => r.month_nu === 11 && r.day_nu === 30)).toMatchObject({ day_of_year: 334, p50: 3950 });
  });

  it('gives Feb 29 its own slot (366) so it never collides with Mar 1 (60)', () => {
    expect(rows.find((r) => r.month_nu === 2 && r.day_nu === 29)?.day_of_year).toBe(366);
    expect(rows.find((r) => r.month_nu === 3 && r.day_nu === 1)?.day_of_year).toBe(60);
    expect(new Set(rows.map((r) => r.day_of_year)).size).toBe(rows.length);
  });

  it('ignores other parameters, other statistics and malformed entries', () => {
    const noisy = {
      features: [{
        properties: {
          data: [
            { parameter_code: '00065', parent_statistic_id: '00003', values: [entry('01-01', ['1', '2', '3', '4', '5', '6', '7'])] },
            { parameter_code: '00060', parent_statistic_id: '00001', values: [entry('01-01', ['1', '2', '3', '4', '5', '6', '7'])] },
            { parameter_code: '00060', parent_statistic_id: '00003', values: [{ ...entry('1-1', ['1', '2', '3', '4', '5', '6', '7']) }] },
          ],
        },
      }],
    };
    expect(parseObservationNormals(noisy)).toEqual([]);
  });

  it('a missing value becomes null, not 0', () => {
    const r = parseObservationNormals({
      features: [{ properties: { data: [{
        parameter_code: '00060', parent_statistic_id: '00003',
        values: [entry('07-15', ['562.0', '778.0', '', '2260.0', '3850.0', '6640.0', '10560.0'])],
      }] } }],
    });
    expect(r[0]).toMatchObject({ p10: 778, p25: null, p50: 2260 });
  });

  it('day_of_year is time-zone independent (no DST collision in spring)', () => {
    const spring = parseObservationNormals({
      features: [{ properties: { data: [{
        parameter_code: '00060', parent_statistic_id: '00003',
        values: ['03-13', '03-14', '03-15'].map((d) => entry(d, ['1', '2', '3', '4', '5', '6', '7'])),
      }] } }],
    });
    expect(spring.map((r) => r.day_of_year)).toEqual([72, 73, 74]);
  });
});
