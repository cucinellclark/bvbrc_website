/* eslint-env jest */
/**
 * Prepared charts for workspace files (widget/viz/Recipes.js): table reading,
 * spec checking, the data each recipe draws, and chart links.
 *
 * Specs arrive in links, so validateSpec is a trust boundary: it must drop
 * what it does not know and refuse columns the file does not have.
 */
const R = require('../viz/Recipes');

const DE = [
  'gene\tlog2FoldChange\tpadj\tbaseMean',
  'a\t2.5\t0.001\t100',
  'b\t-3.1\t0.0001\t50',
  'c\t0.2\t0.8\t75',
  'd\t1.5\tNA\t20',
  'e\t4\t0\t10'
].join('\n');

describe('parseTable', () => {
  test('tab file with a header: names and types', () => {
    const t = R.parseTable(DE, 'x.tsv');
    expect(t.hasHeader).toBe(true);
    expect(t.rowCount).toBe(5);
    expect(t.columns.map((c) => [c.name, c.type])).toEqual([
      ['gene', 'text'], ['log2FoldChange', 'number'], ['padj', 'number'], ['baseMean', 'number']
    ]);
  });

  test('file with no header gets column_N names', () => {
    const t = R.parseTable('chr1\t1\t10\nchr1\t2\t12\nchr2\t1\t9\n', 'depth.txt');
    expect(t.hasHeader).toBe(false);
    expect(t.columns.map((c) => c.name)).toEqual(['column_1', 'column_2', 'column_3']);
    expect(t.rowCount).toBe(3);
  });

  test('csv with quoted commas, CRLF line ends and a blank line', () => {
    const t = R.parseTable('name,count\r\n"Smith, J",3\r\n\r\n"say ""hi""",4\r\n', 'x.csv');
    expect(t.rows).toEqual([['Smith, J', '3'], ['say "hi"', '4']]);
    expect(t.columns[1].type).toBe('number');
  });

  test('## lines are skipped and a # line is the header', () => {
    const t = R.parseTable('##fileformat=VCF\n#CHROM\tPOS\tQUAL\nc1\t5\t30\nc1\t9\t40\n', 'x.vcf');
    expect(t.columns.map((c) => c.name)).toEqual(['CHROM', 'POS', 'QUAL']);
    expect(t.rowCount).toBe(2);
  });

  test('a header shorter than the data means numbered columns, with a note', () => {
    const t = R.parseTable('a\tb\nx\t1\t2\ny\t3\t4\n', 'm.tsv');
    expect(t.columns.map((c) => c.name)).toEqual(['column_1', 'column_2', 'column_3']);
    expect(t.notes.length).toBe(1);
  });

  test('repeated header names are made unique', () => {
    const t = R.parseTable('id\tval\tval\na\t1\t2\n', 'x.tsv');
    expect(t.columns.map((c) => c.name)).toEqual(['id', 'val', 'val_2']);
  });
});

describe('validateSpec', () => {
  const t = R.parseTable(DE, 'x.tsv');

  test('a good spec is kept, with default options filled in', () => {
    const r = R.validateSpec({ recipe: 'scatter', cols: { x: 'baseMean', y: 'log2FoldChange' } }, t);
    expect(r.ok).toBe(true);
    expect(r.spec.opts).toEqual({ logX: false, logY: false });
  });

  test('unknown recipe, missing column and text-for-number are refused', () => {
    expect(R.validateSpec({ recipe: 'pie' }, t).ok).toBe(false);
    expect(R.validateSpec({ recipe: 'histogram', cols: { value: 'nope' } }, t).errors[0]).toMatch(/no column named "nope"/);
    expect(R.validateSpec({ recipe: 'histogram', cols: { value: 'gene' } }, t).errors[0]).toMatch(/not a numeric column/);
    expect(R.validateSpec({ recipe: 'scatter', cols: { x: 'padj' } }, t).errors[0]).toMatch(/Choose a column for: Y/);
  });

  test('unknown keys are dropped and option values forced into range', () => {
    const r = R.validateSpec({
      recipe: 'bar',
      cols: { label: 'gene', value: 'baseMean', evil: '<script>' },
      opts: { top: 99999, agg: 'drop table', onload: 'x' },
      script: 'alert(1)'
    }, t);
    expect(r.ok).toBe(true);
    expect(r.spec).toEqual({
      v: 1, recipe: 'bar', cols: { label: 'gene', value: 'baseMean' }, opts: { agg: 'sum', top: 200 }
    });
  });

  test('column names match without regard to case', () => {
    const r = R.validateSpec({ recipe: 'histogram', cols: { value: 'PADJ' } }, t);
    expect(r.spec.cols.value).toBe('padj');
  });
});

describe('suggest', () => {
  test('a differential expression table gets a volcano plot', () => {
    const s = R.suggest(R.parseTable(DE, 'x.tsv'));
    expect(s.recipe).toBe('volcano');
    expect(s.cols).toEqual({ fc: 'log2FoldChange', p: 'padj', label: 'gene' });
  });

  test('names and one number: ranked bars; one number only: histogram', () => {
    expect(R.suggest(R.parseTable('taxon\treads\nA\t5\nB\t9\n', 'x.tsv')).recipe).toBe('bar');
    expect(R.suggest(R.parseTable('len\n5\n9\n7\n', 'x.tsv')).recipe).toBe('histogram');
  });

  test('positions in order with depths: a line', () => {
    const rows = ['pos\tdepth'];
    for (let i = 1; i <= 100; i++) rows.push(i + '\t' + (i % 7));
    const s = R.suggest(R.parseTable(rows.join('\n'), 'x.tsv'));
    expect(s.recipe).toBe('line');
    expect(s.cols).toEqual({ x: 'pos', y: ['depth'] });
  });

  test('a headerless depth file (contig, position, depth) with 60,000 rows: a line', () => {
    const rows = [];
    for (let i = 1; i <= 60000; i++) rows.push('NC_1\t' + i + '\t' + (i % 50));
    const s = R.suggest(R.parseTable(rows.join('\n'), 'depth.txt'));
    expect(s.recipe).toBe('line');
    expect(s.cols).toEqual({ x: 'column_2', y: ['column_3'] });
  });

  test('every suggestion passes its own check', () => {
    [DE, 'taxon\treads\nA\t5\nB\t9\n', 'g\tv\nx\t1\nx\t2\ny\t3\ny\t5\n', 'a\tb\n1\t2\n3\t4\n'].forEach((text) => {
      const t = R.parseTable(text, 'x.tsv');
      expect(R.validateSpec(R.suggest(t), t).ok).toBe(true);
    });
  });
});

describe('shape', () => {
  test('ranked bars: repeated names summed, largest first, top N noted', () => {
    const t = R.parseTable('k\tv\na\t1\nb\t5\na\t3\nc\t2\n', 'x.tsv');
    const m = R.shape({ recipe: 'bar', cols: { label: 'k', value: 'v' }, opts: { top: 2 } }, t);
    expect(m.categories).toEqual(['b', 'a']);
    expect(m.series[0].values).toEqual([5, 4]);
    expect(m.notes.join(' ')).toMatch(/top 2 of 3/);
  });

  test('bars with no value column count rows', () => {
    const t = R.parseTable('k\tv\na\t1\nb\t5\na\t3\n', 'x.tsv');
    const m = R.shape({ recipe: 'bar', cols: { label: 'k' } }, t);
    expect(m.categories).toEqual(['a', 'b']);
    expect(m.series[0].values).toEqual([2, 1]);
  });

  test('stacked bars as percent add up to 100', () => {
    const t = R.parseTable('s\tx\ty\nA\t1\t3\nB\t2\t2\n', 'x.tsv');
    const m = R.shape({ recipe: 'stacked_bar', cols: { label: 's', values: ['x', 'y'] }, opts: { normalize: true } }, t);
    expect(m.series.map((s) => s.values[m.categories.indexOf('A')])).toEqual([25, 75]);
  });

  test('stacked bars split by a group column', () => {
    const t = R.parseTable('sample\ttaxon\treads\nS1\tE\t5\nS1\tK\t1\nS2\tE\t2\n', 'x.tsv');
    const m = R.shape({ recipe: 'stacked_bar', cols: { label: 'sample', values: ['reads'], group: 'taxon' } }, t);
    expect(m.categories).toEqual(['S1', 'S2']);
    expect(m.series).toEqual([{ name: 'E', values: [5, 2] }, { name: 'K', values: [1, 0] }]);
  });

  test('histogram counts every value once', () => {
    const t = R.parseTable('v\n1\n2\n2\n10\nNA\n', 'x.tsv');
    const m = R.shape({ recipe: 'histogram', cols: { value: 'v' }, opts: { bins: 3 } }, t);
    expect(m.bins.map((b) => b.count)).toEqual([3, 0, 1]);
    expect(m.notes.join(' ')).toMatch(/1 rows without a number/);
  });

  test('box plot quartiles and outliers', () => {
    const t = R.parseTable('v\n1\n2\n3\n4\n5\n100\n', 'x.tsv');
    const g = R.shape({ recipe: 'box', cols: { value: 'v' } }, t).groups[0];
    expect(g.median).toBe(3.5);
    expect(g.outliers).toEqual([100]);
    expect(g.whiskerHi).toBe(5);
  });

  test('volcano: classes, counts, and P = 0 kept', () => {
    const m = R.shape({ recipe: 'volcano', cols: { fc: 'log2FoldChange', p: 'padj', label: 'gene' } }, R.parseTable(DE, 'x.tsv'));
    expect(m.counts).toEqual({ Up: 2, Down: 1, 'Not significant': 1 });
    expect(m.points.length).toBe(4);
    const top = m.points.filter((p) => p.label === 'e')[0];
    expect(isFinite(top.y)).toBe(true);
    expect(top.y).toBeGreaterThan(4);
    expect(m.notes.join(' ')).toMatch(/1 rows without a fold change/);
  });

  test('scatter samples a very large table and says so', () => {
    const rows = ['x\ty'];
    for (let i = 0; i < R.MAX_POINTS + 500; i++) rows.push(i + '\t' + (i * 2));
    const m = R.shape({ recipe: 'scatter', cols: { x: 'x', y: 'y' } }, R.parseTable(rows.join('\n'), 'x.tsv'));
    expect(m.points.length).toBe(R.MAX_POINTS);
    expect(m.notes.join(' ')).toMatch(/evenly sampled/);
  });

  test('a long line keeps its peak when thinned', () => {
    const rows = ['pos\tdepth'];
    for (let i = 0; i < 50000; i++) rows.push(i + '\t' + (i === 31337 ? 999 : 5));
    const m = R.shape({ recipe: 'line', cols: { x: 'pos', y: ['depth'] } }, R.parseTable(rows.join('\n'), 'x.tsv'));
    expect(m.series[0].points.length).toBeLessThanOrEqual(2000);
    expect(Math.max.apply(null, m.series[0].points.map((p) => p[1]))).toBe(999);
  });

  test('heatmap from a wide table: all numeric columns when none are named', () => {
    const t = R.parseTable('gene\ts1\ts2\ts3\tnote\ng1\t1\t2\t3\tx\ng2\t5\t5\t5\ty\ng3\t0\tNA\t9\tz\n', 'x.tsv');
    const m = R.shape({ recipe: 'heatmap', cols: { label: 'gene' } }, t);
    expect(m.cols).toEqual(['s1', 's2', 's3']);
    expect(m.rows).toEqual(['g1', 'g2', 'g3']);
    expect(m.cells).toEqual([[1, 2, 3], [5, 5, 5], [0, null, 9]]);
    expect([m.min, m.max, m.diverging]).toEqual([0, 9, false]);
  });

  test('heatmap colored within each row, and the most varying rows kept in file order', () => {
    const t = R.parseTable('gene\ts1\ts2\ng1\t1\t3\ng2\t5\t5\ng3\t0\t100\ng4\t7\t8\n', 'x.tsv');
    const m = R.shape({ recipe: 'heatmap', cols: { label: 'gene', values: ['s1', 's2'] }, opts: { scale: 'row', top: 2 } }, t);
    expect(m.rows).toEqual(['g1', 'g3']);
    expect(m.diverging).toBe(true);
    expect(m.cells[0][0]).toBeCloseTo(-0.7071, 3);
    expect(m.raw[1]).toEqual([0, 100]);
    expect(m.notes.join(' ')).toMatch(/2 rows that vary most, of 4/);
  });

  test('heatmap from a long table: columns from a group column, repeats added up', () => {
    const t = R.parseTable('sample\ttaxon\treads\nS1\tE\t5\nS1\tK\t1\nS2\tE\t2\nS1\tE\t1\n', 'x.tsv');
    const m = R.shape({ recipe: 'heatmap', cols: { label: 'taxon', group: 'sample' } }, t);
    expect(m.rows).toEqual(['E', 'K']);
    expect(m.cols).toEqual(['S1', 'S2']);
    expect(m.cells).toEqual([[6, 2], [1, null]]);
  });

  test('heatmap takes up to 40 value columns, other charts 8', () => {
    const names = [];
    for (let i = 0; i < 45; i++) names.push('c' + i);
    const t = R.parseTable('id\t' + names.join('\t') + '\na\t' + names.map((n, i) => i).join('\t') + '\nb\t' + names.map((n, i) => i * 2).join('\t') + '\n', 'x.tsv');
    expect(R.validateSpec({ recipe: 'heatmap', cols: { label: 'id', values: names } }, t).spec.cols.values.length).toBe(40);
    expect(R.validateSpec({ recipe: 'line', cols: { y: names } }, t).spec.cols.y.length).toBe(8);
    expect(R.shape({ recipe: 'heatmap', cols: { label: 'id' } }, t).cols.length).toBe(40);
  });

  test('an invalid spec gives errors, not a chart', () => {
    expect(R.shape({ recipe: 'scatter', cols: { x: 'gene', y: 'padj' } }, R.parseTable(DE, 'x.tsv')).error).toBeTruthy();
  });
});

describe('links and saved charts', () => {
  const spec = {
    v: 1, recipe: 'bar', cols: { label: 'Gène & co=1', value: 'n' }, opts: { agg: 'sum', top: 25 }
  };

  test('a spec survives the link, and the value has no & = or #', () => {
    const value = R.encodeSpec(spec);
    expect(value).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(R.decodeSpec(value)).toEqual(spec);
  });

  test('link to a file with spaces and # in its name', () => {
    const path = '/user@patricbrc.org/home/My Jobs/run #2/out.tsv';
    const link = R.buildLink(path, spec);
    expect(link.indexOf('/view/Visualize/user@patricbrc.org/home/My%20Jobs/run%20%232/out.tsv#spec=')).toBe(0);
    expect(R.parseLink(link)).toEqual({ path: path, spec: spec });
    expect(R.parseLink('https://www.bv-brc.org' + link)).toEqual({ path: path, spec: spec });
  });

  test('other links and broken values are not charts', () => {
    expect(R.parseLink('/view/Genome/83332.12')).toBe(null);
    expect(R.parseLink('/view/Visualize/u@x/home/f.tsv#spec=%%%').spec).toBe(null);
    expect(R.decodeSpec('bm90IGpzb24')).toBe(null);
    expect(R.decodeSpec(R.encodeSpec([1, 2]))).toBe(null);
  });

  test('the file path from the page address keeps the account name', () => {
    // what the router really hands a viewer: "/view" is already gone
    const path = '/user@patricbrc.org/home/My Jobs/.run #2/out.tsv';
    const encoded = R.encodePath(path);
    expect(R.pathFromPathname('/Visualize' + encoded)).toBe(path);
    expect(R.pathFromPathname('/view/Visualize' + encoded)).toBe(path);
    expect(R.pathFromPathname('/Visualize/')).toBe('');
    expect(R.pathFromPathname('/Visualize/a%')).toBe('');
  });

  test('the website prefix /public is not part of the service path', () => {
    expect(R.servicePath('/public/u@x.org/ws/f.tsv')).toBe('/u@x.org/ws/f.tsv');
    expect(R.servicePath('/publicity@x.org/ws/f.tsv')).toBe('/publicity@x.org/ws/f.tsv');
  });

  test('error text: Error, plain string, workspace wrapper, nothing', () => {
    expect(R.errorText(new Error('too large'), 'x')).toBe('too large');
    expect(R.errorText('_ERROR_User lacks permission to /a!_ERROR_', 'x')).toBe('User lacks permission to /a');
    expect(R.errorText('no such file', 'x')).toBe('no such file');
    expect(R.errorText(undefined, 'x')).toBe('x');
  });

  test('chart file round trip, and other json is not a chart', () => {
    const file = JSON.stringify(R.toChartFile(spec, '/u@x/home/f.tsv'));
    expect(R.fromChartFile(file)).toEqual({ source: '/u@x/home/f.tsv', spec: spec });
    expect(R.fromChartFile('{"lcbs": []}')).toBe(null);
    expect(R.fromChartFile('{"bvbrc_chart": 1, "source": "javascript:x", "spec": {}}')).toBe(null);
    expect(R.isChartFile('Top taxa.chart.json')).toBe(true);
    expect(R.isChartFile('alignment.json')).toBe(false);
  });

  test('file names from titles', () => {
    expect(R.safeName('reads / sample: "A"')).toBe('reads sample A');
    expect(R.safeName('')).toBe('chart');
  });
});
