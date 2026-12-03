import { readFileSync } from 'fs';

export function loadMeasuredAxes(file = 'src/data/measured-sources.json') {
  const data = JSON.parse(readFileSync(file, 'utf8'));
  return data.axes || [];
}
