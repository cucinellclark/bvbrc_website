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
      v: 1, recipe: 'bar', cols: { label: 'gene', value: 'baseMean' }, opts: { agg: 'sum', top: 200, sort: 'largest' }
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

  test('long series share the same rows, so one x never mixes values from different rows', () => {
    const rows = ['a\tb'];
    for (let i = 1; i <= 5000; i++) rows.push(((i * 7919) % 1000) + '\t' + ((i * 104729) % 1000));
    const t = R.parseTable(rows.join('\n'), 'x.tsv');
    const m = R.shape({ recipe: 'line', cols: { y: ['a', 'b'] } }, t);
    expect(m.series[0].points.length).toBeLessThan(5000);
    m.series[0].points.forEach((p, k) => {
      const q = m.series[1].points[k];
      expect(q[0]).toBe(p[0]);
      expect([String(p[1]), String(q[1])]).toEqual(t.rows[p[0] - 1]);
    });
  });

  test('a line stops at missing values, and the note says how many there are', () => {
    const t = R.parseTable('pos\ta\tb\n1\t5\t1\n2\t6\t1\n3\tNA\t1\n4\t7\t1\n5\tNA\t1\n6\t8\t1\n7\t9\t1\n', 'x.tsv');
    const m = R.shape({ recipe: 'line', cols: { x: 'pos', y: ['a', 'b'] } }, t);
    expect(m.series[0].segments).toEqual([[[1, 5], [2, 6]], [[4, 7]], [[6, 8], [7, 9]]]);
    expect(m.series[0].points[2]).toEqual([3, null]);
    expect(m.series[1].segments.length).toBe(1);
    expect(m.series[0].n).toBe(5);
    expect(m.notes.join(' ')).toMatch(/out of 7: a \(2\)\. /);
  });

  test('a long series keeps a gap that is wider than one stretch', () => {
    const rows = ['pos\ty'];
    for (let i = 1; i <= 10000; i++) rows.push(i + '\t' + (i > 4000 && i <= 6000 ? 'NA' : i % 10));
    const m = R.shape({ recipe: 'line', cols: { x: 'pos', y: ['y'] } }, R.parseTable(rows.join('\n'), 'x.tsv'));
    expect(m.series[0].segments.length).toBe(2);
    expect(m.series[0].segments[0].slice(-1)[0][0]).toBeLessThanOrEqual(4000);
    expect(m.series[0].segments[1][0][0]).toBeGreaterThan(6000);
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

describe('row filters', () => {
  const T = R.parseTable([
    'gene\ttype\tscore\tnote',
    'g1\tsnp\t5\talpha',
    'g2\tindel\t12\t',
    'g3\tsnp\t20\tBeta one',
    'g4\tsnp\tNA\tbeta two',
    'g5\tother\t7\tgamma',
    'g6\tsnp\t9\tdelta',
    'g7\tindel\t3\tepsilon',
    'g8\tsnp\t15\tzeta',
    'g9\tsnp\t11\teta',
    'g10\tother\t2\ttheta'
  ].join('\n'), 'x.tsv');
  const bar = (filters) => R.shape({ recipe: 'bar', cols: { label: 'gene', value: 'score' }, filters }, T);
  const kept = (filters) => bar(filters).categories.slice().sort();

  test('the table reads as expected', () => {
    expect(T.columns.map((c) => c.type)).toEqual(['text', 'text', 'number', 'text']);
  });

  test('numeric conditions keep only rows with a number that passes', () => {
    expect(kept([{ col: 'score', op: 'ge', value: 12 }])).toEqual(['g2', 'g3', 'g8']);
    expect(kept([{ col: 'score', op: 'lt', value: '5' }])).toEqual(['g10', 'g7']);
    expect(kept([{ col: 'score', op: 'between', value: [9, 5] }])).toEqual(['g1', 'g5', 'g6']);
    expect(kept([{ col: 'score', op: 'ne', value: 5 }]).length).toBe(8);
  });

  test('text conditions: one of, not one of, contains (any case)', () => {
    expect(kept([{ col: 'type', op: 'in', value: ['indel', 'other'] }])).toEqual(['g10', 'g2', 'g5', 'g7']);
    expect(kept([{ col: 'type', op: 'not_in', value: ['snp'] }])).toEqual(['g10', 'g2', 'g5', 'g7']);
    expect(kept([{ col: 'note', op: 'contains', value: 'BETA' }])).toEqual(['g3']);
    expect(R.applyFilters(T, R.validateSpec({ recipe: 'bar', cols: { label: 'gene' }, filters: [{ col: 'note', op: 'contains', value: 'beta' }] }, T).spec.filters).rowCount).toBe(2);
  });

  test('has a value / is empty', () => {
    expect(kept([{ col: 'note', op: 'empty' }])).toEqual(['g2']);
    expect(R.shape({ recipe: 'bar', cols: { label: 'gene' }, filters: [{ col: 'score', op: 'empty' }] }, T).categories).toEqual(['g4']);
  });

  test('every filter must pass, rows are filtered before values are added up, and a note says how many are kept', () => {
    const m = R.shape({
      recipe: 'bar', cols: { label: 'type', value: 'score' }, filters: [{ col: 'score', op: 'gt', value: 4 }, { col: 'type', op: 'not_in', value: ['other'] }]
    }, T);
    expect(m.categories).toEqual(['snp', 'indel']);
    expect(m.series[0].values).toEqual([60, 12]);
    expect([m.rowCount, m.totalRows, m.filtered]).toEqual([6, 10, true]);
    expect(m.notes.join(' ')).toMatch(/Filters keep 6 of 10 rows/);
  });

  test('no filters: the same table, no note', () => {
    expect(R.applyFilters(T, undefined)).toBe(T);
    expect(bar(undefined).filtered).toBeUndefined();
    expect(bar([]).notes.join(' ')).not.toMatch(/Filters keep/);
  });

  test('nothing passes: an empty chart that says so', () => {
    const m = bar([{ col: 'score', op: 'gt', value: 1000 }]);
    expect([m.empty, m.rowCount, m.filtered]).toEqual([true, 0, true]);
  });

  test('a line drawn by row number keeps each row\'s number in the file', () => {
    const m = R.shape({ recipe: 'line', cols: { y: ['score'] }, filters: [{ col: 'type', op: 'in', value: ['indel'] }] }, T);
    expect(m.series[0].points).toEqual([[2, 12], [7, 3]]);
  });

  test('an unfinished filter is left out quietly; a wrong one is left out with a message', () => {
    const check = (filters) => R.validateSpec({ recipe: 'bar', cols: { label: 'gene' }, filters }, T);
    const unfinished = check([{ col: '', op: '' }, { col: 'score', op: 'gt' }, { col: 'score', op: 'between', value: [1, null] },
      { col: 'type', op: 'in', value: [] }, { col: 'note', op: 'contains', value: '  ' }, null]);
    expect(unfinished.ok).toBe(true);
    expect(unfinished.spec.filters).toBeUndefined();
    const wrong = check([{ col: 'nope', op: 'filled' }, { col: 'type', op: 'gt', value: 1 }, { col: 'score', op: 'evil', value: 1 }, { col: 'SCORE', op: 'le', value: 9 }]);
    expect(wrong.errors.length).toBe(3);
    expect(wrong.spec.filters).toEqual([{ col: 'score', op: 'le', value: 9 }]);
  });

  test('limits: number of filters, number and length of listed values; unknown keys dropped', () => {
    const many = [];
    for (let i = 0; i < 20; i++) many.push({ col: 'score', op: 'gt', value: i, extra: 'x' });
    const values = [];
    for (let i = 0; i < 100; i++) values.push('v' + i);
    values.push('y'.repeat(500));
    const s = R.validateSpec({ recipe: 'bar', cols: { label: 'gene' }, filters: many }, T).spec;
    expect(s.filters.length).toBe(R.MAX_FILTERS);
    expect(s.filters[0]).toEqual({ col: 'score', op: 'gt', value: 0 });
    const listed = R.validateSpec({ recipe: 'bar', cols: { label: 'gene' }, filters: [{ col: 'type', op: 'in', value: values }] }, T).spec.filters[0].value;
    expect(listed.length).toBe(R.MAX_FILTER_VALUES);
    expect(R.validateSpec({ recipe: 'bar', cols: { label: 'gene' }, filters: [{ col: 'type', op: 'in', value: ['y'.repeat(500)] }] }, T).spec.filters[0].value[0].length).toBe(100);
  });

  test('filters survive a link, even the largest set', () => {
    const values = [];
    for (let i = 0; i < 30; i++) values.push(String(i).repeat(50).slice(0, 100));
    const filters = [];
    for (let i = 0; i < R.MAX_FILTERS; i++) filters.push({ col: 'type', op: 'in', value: values });
    const spec = R.validateSpec({ recipe: 'bar', cols: { label: 'gene' }, filters }, T).spec;
    expect(R.parseLink(R.buildLink('/u@x.org/home/a.tsv', spec)).spec).toEqual(spec);
  });

  test('editor helpers: conditions by column type, values by how common, numeric range', () => {
    expect(R.filterOps(R.findColumn(T, 'score')).map((o) => o.id)).toEqual(['gt', 'ge', 'lt', 'le', 'between', 'eq', 'ne', 'in', 'not_in', 'filled', 'empty']);
    expect(R.filterOps(R.findColumn(T, 'type')).map((o) => o.id)).toEqual(['in', 'not_in', 'contains', 'not_contains', 'filled', 'empty']);
    expect(R.columnValues(T, 'type')).toEqual({
      values: [{ value: 'snp', count: 6 }, { value: 'indel', count: 2 }, { value: 'other', count: 2 }]
    });
    expect(R.columnRange(T, 'score')).toEqual({ min: 2, max: 20 });
    expect(R.columnRange(T, 'note')).toBe(null);
  });

  test('cells with no value are the value "(empty)": listed, and can be left out or shown alone', () => {
    const t = R.parseTable('id\tgroup\tn\na\tx\t1\nb\t\t2\nc\tNA\t3\nd\ty\t4\ne\tx\t5\nf\t-\t6\n', 't.tsv');
    expect(R.columnValues(t, 'group').values).toEqual([
      { value: '(empty)', count: 3 }, { value: 'x', count: 2 }, { value: 'y', count: 1 }
    ]);
    const ids = (filters) => R.shape({ recipe: 'bar', cols: { label: 'id' }, filters }, t).categories.slice().sort();
    expect(ids([{ col: 'group', op: 'not_in', value: ['(empty)'] }])).toEqual(['a', 'd', 'e']);
    expect(ids([{ col: 'group', op: 'in', value: ['(empty)', 'y'] }])).toEqual(['b', 'c', 'd', 'f']);
  });

  test('the value list holds every value, so the last rows of a long file can be found (HTSeq counts)', () => {
    const rows = [];
    for (let i = 1; i <= 6000; i++) rows.push('fig|1.2.peg.' + i + '\t' + (i % 90));
    rows.push('__no_feature\t1880000', '__ambiguous\t107800');
    const t = R.parseTable(rows.join('\n'), 'gene_counts_matrix.tsv');
    const found = R.columnValues(t, 'column_1').values.filter((d) => d.value.indexOf('__') === 0).map((d) => d.value);
    expect(found).toEqual(['__ambiguous', '__no_feature']);
  });

  test('values that are equally common are listed in number order, not text order', () => {
    const t = R.parseTable('pos\tn\n100\t1\n9\t1\n10\t1\n1000\t1\n2\t1\n2\t1\n', 't.tsv');
    expect(R.columnValues(t, 'pos').values.map((d) => d.value)).toEqual(['2', '9', '10', '100', '1000']);
    const d = R.parseTable('x\tn\n0.2\t1\n-0.273\t1\n0.057\t1\n-0.472\t1\n1e3\t1\n', 't.tsv');
    expect(R.columnValues(d, 'x').values.map((v) => Number(v.value))).toEqual([-0.472, -0.273, 0.057, 0.2, 1000]);
  });

  test('leaving a value out by clicking its bar: one "is not one of" filter per column, no repeats', () => {
    const t = R.parseTable('id\tgroup\tn\na\tx\t1\nb\t\t2\nc\tNA\t3\nd\ty\t4\ne\tx\t5\nf\t-\t6\n', 't.tsv');
    const spec = { recipe: 'bar', cols: { label: 'group' } };
    const before = R.shape(spec, t);
    expect(before.pickColumn).toBe('group');
    expect(before.categories).toEqual(['(empty)', 'x', 'y']);
    expect(R.leaveOut(spec, before.pickColumn, '(empty)')).toBe(true);
    expect(R.leaveOut(spec, 'group', '(empty)')).toBe(false);
    expect(R.leaveOut(spec, 'group', 'y')).toBe(true);
    expect(spec.filters).toEqual([{ col: 'group', op: 'not_in', value: ['(empty)', 'y'] }]);
    expect(R.shape(spec, t).categories).toEqual(['x']);
    expect(R.leaveOut(spec, 'id', 'a')).toBe(true);
    expect(spec.filters.length).toBe(2);
  });

  test('leaving out: a full list starts another filter, and stops when there is no room', () => {
    const spec = { recipe: 'bar', cols: { label: 'gene' } };
    let added = 0;
    for (let i = 0; i < 500; i++) if (R.leaveOut(spec, 'gene', 'v' + i)) added++;
    expect(added).toBe(R.MAX_FILTERS * R.MAX_FILTER_VALUES);
    expect(spec.filters.length).toBe(R.MAX_FILTERS);
  });

  test('only charts whose bars or boxes are values of one column can be clicked to leave out', () => {
    expect(R.shape({ recipe: 'box', cols: { value: 'score', group: 'type' } }, T).pickColumn).toBe('type');
    expect(R.shape({ recipe: 'box', cols: { value: 'score' } }, T).pickColumn).toBeUndefined();
    expect(R.shape({ recipe: 'histogram', cols: { value: 'score' } }, T).pickColumn).toBeUndefined();
  });
});

describe('order', () => {
  const T = R.parseTable('gene\tgroup\ta\tb\ngene10\tx\t5\t1\ngene2\ty\t9\t1\nGene1\tx\t1\t7\ngene3\tz\t7\t2\n', 'x.tsv');
  const bars = (opts) => R.shape({ recipe: 'bar', cols: { label: 'gene', value: 'a' }, opts }, T);

  test('ranked bars: largest first unless asked; names sort the way people read them', () => {
    expect(bars({}).categories).toEqual(['gene2', 'gene3', 'gene10', 'Gene1']);
    expect(bars({ sort: 'smallest' }).categories).toEqual(['Gene1', 'gene10', 'gene3', 'gene2']);
    expect(bars({ sort: 'file' }).categories).toEqual(['gene10', 'gene2', 'Gene1', 'gene3']);
    expect(bars({ sort: 'name' }).categories).toEqual(['Gene1', 'gene2', 'gene3', 'gene10']);
    expect(bars({ sort: 'sideways' }).categories).toEqual(bars({}).categories);
  });

  test('when names are left out, "smallest" keeps the lowest and every other order keeps the largest', () => {
    expect(bars({ sort: 'smallest', top: 2 }).categories).toEqual(['Gene1', 'gene10']);
    expect(bars({ sort: 'smallest', top: 2 }).notes.join(' ')).toMatch(/lowest 2 of 4/);
    expect(bars({ sort: 'file', top: 2 }).categories).toEqual(['gene2', 'gene3']);
    expect(bars({ sort: 'name', top: 3 }).categories).toEqual(['gene2', 'gene3', 'gene10']);
    expect(bars({ sort: 'name', top: 3 }).series[0].values).toEqual([9, 7, 5]);
  });

  test('stacked bars keep file order by default and can go by total', () => {
    const stacked = (opts) => R.shape({ recipe: 'stacked_bar', cols: { label: 'gene', values: ['a', 'b'] }, opts }, T);
    expect(stacked({}).categories).toEqual(['gene10', 'gene2', 'Gene1', 'gene3']);
    expect(stacked({ sort: 'largest' }).categories).toEqual(['gene2', 'gene3', 'Gene1', 'gene10']);
    expect(stacked({ sort: 'largest' }).series[0].values).toEqual([9, 7, 1, 5]);
    expect(stacked({ top: 2 }).categories).toEqual(['gene2', 'gene3']);
  });

  test('box plots by median, heatmap rows by average', () => {
    const box = (opts) => R.shape({ recipe: 'box', cols: { value: 'a', group: 'group' }, opts }, T).groups.map((g) => g.name);
    expect(box({})).toEqual(['x', 'y', 'z']);
    expect(box({ sort: 'largest' })).toEqual(['y', 'z', 'x']);
    expect(box({ sort: 'smallest' })).toEqual(['x', 'z', 'y']);
    const heat = (opts) => R.shape({ recipe: 'heatmap', cols: { label: 'gene', values: ['a', 'b'] }, opts }, T);
    expect(heat({}).rows).toEqual(['gene10', 'gene2', 'Gene1', 'gene3']);
    expect(heat({ sort: 'largest' }).rows).toEqual(['gene2', 'gene3', 'Gene1', 'gene10']);
    expect(heat({ sort: 'largest' }).cells[0]).toEqual([9, 1]);
    expect(heat({ sort: 'name' }).rows).toEqual(['Gene1', 'gene2', 'gene3', 'gene10']);
  });
});

describe('text and axes', () => {
  const T = R.parseTable('gene\tgroup\ta\tb\ng1\tx\t1\t10\ng2\ty\t5\t-20\ng3\tx\t9\t30\ng4\ty\t50\t40\n', 'x.tsv');
  const clean = (extra) => R.validateSpec(Object.assign({ recipe: 'scatter', cols: { x: 'a', y: 'b' } }, extra), T).spec;

  test('axis settings from a link: text is trimmed and cut, numbers checked, the rest dropped', () => {
    expect(clean({
      axes: {
        x: { title: '  Depth  ', min: '0', max: 10, hideTitle: 'yes', format: { style: 'plain', decimals: 99, suffix: ' reads per kb' }, evil: 1 },
        y: { title: 'y'.repeat(300), min: 5, max: 5, format: { style: 'rainbow', decimals: 3 } },
        z: { title: 'no such axis' }
      }
    }).axes).toEqual({
      x: { title: 'Depth', min: 0, max: 10, format: { style: 'plain', decimals: 6, suffix: ' reads p' } },
      y: { title: 'y'.repeat(80) }
    });
    expect(clean({ axes: { x: { min: 'abc', title: '   ' } } }).axes).toBeUndefined();
    expect(clean({ axes: 'x' }).axes).toBeUndefined();
    expect(clean({ axes: { y: { hideTitle: true, format: { suffix: '%' } } } }).axes).toEqual({ y: { hideTitle: true, format: { suffix: '%' } } });
  });

  test('subtitle, caption and notes-in-picture', () => {
    expect(clean({ text: { subtitle: ' Run 2 ', caption: 'c'.repeat(900), notes: true, other: 1 } }).text)
      .toEqual({ subtitle: 'Run 2', caption: 'c'.repeat(500), notes: true });
    expect(clean({ text: { subtitle: 5, notes: 'yes' } }).text).toBeUndefined();
    expect(R.shape({ recipe: 'scatter', cols: { x: 'a', y: 'b' }, text: { caption: 'Source: me' } }, T).text).toEqual({ caption: 'Source: me' });
    expect(R.shape({ recipe: 'scatter', cols: { x: 'a', y: 'b' } }, T).text).toEqual({});
  });

  test('which axes a chart has decides which settings reach the drawing', () => {
    const axes = { x: { title: 'X', min: 0, max: 20 }, y: { title: 'Y', min: 0, format: { style: 'plain' } } };
    const shape = (spec) => R.shape(Object.assign({ axes }, spec), T);
    expect(shape({ recipe: 'scatter', cols: { x: 'a', y: 'b' } }).axisUse).toEqual({ x: 'number', y: 'number' });
    expect(shape({ recipe: 'scatter', cols: { x: 'a', y: 'b' } }).axes).toEqual(axes);
    const bar = shape({ recipe: 'bar', cols: { label: 'gene', value: 'a' } });
    expect(bar.axisUse).toEqual({ x: 'number', y: null });
    expect(bar.axes).toEqual({ x: axes.x });
    const box = shape({ recipe: 'box', cols: { value: 'a', group: 'group' } });
    expect(box.axisUse).toEqual({ x: 'title', y: 'number' });
    expect(box.axes).toEqual({ x: { title: 'X' }, y: axes.y });
    expect(shape({ recipe: 'box', cols: { value: 'a' } }).axisUse).toEqual({ x: null, y: 'number' });
    expect(shape({ recipe: 'heatmap', cols: { label: 'gene', values: ['a', 'b'] } }).axes).toEqual({});
    expect(R.shape({ recipe: 'scatter', cols: { x: 'a', y: 'b' } }, T).axes).toEqual({});
  });

  test('a range never hides data without saying so', () => {
    const notes = (spec) => R.shape(spec, T).notes.join(' ');
    expect(notes({ recipe: 'scatter', cols: { x: 'a', y: 'b' }, axes: { x: { max: 10 }, y: { min: 0 } } })).toMatch(/2 points are outside the axis range/);
    expect(notes({ recipe: 'scatter', cols: { x: 'a', y: 'b' }, axes: { x: { min: 0, max: 100 } } })).toBe('');
    expect(notes({ recipe: 'bar', cols: { label: 'gene', value: 'a' }, axes: { x: { max: 10 } } })).toMatch(/1 bars are cut short or hidden/);
    expect(notes({ recipe: 'line', cols: { x: 'a', y: ['b'] }, axes: { y: { min: 0 } } })).toMatch(/1 values are outside the axis range/);
    expect(notes({ recipe: 'box', cols: { value: 'a', group: 'group' }, axes: { y: { max: 10 } } })).toMatch(/1 boxes have values outside/);
    expect(notes({ recipe: 'histogram', cols: { value: 'a' }, opts: { bins: 5 }, axes: { x: { max: 20 } } })).toMatch(/1 rows are outside the axis range/);
  });

  test('a log axis cannot start at or below zero: the lowest value is dropped with a note, the highest kept', () => {
    const m = R.shape({ recipe: 'scatter', cols: { x: 'a', y: 'b' }, opts: { logX: true }, axes: { x: { min: 0, max: 100 }, y: { min: -50 } } }, T);
    expect(m.axes).toEqual({ x: { max: 100 }, y: { min: -50 } });
    expect(m.notes.join(' ')).toMatch(/log axis cannot start at or below zero/);
  });

  test('text and axis settings survive a link', () => {
    const spec = clean({
      axes: { x: { title: 'Depth (×)', min: -1.5, format: { style: 'scientific', decimals: 1 } }, y: { hideTitle: true } }, text: { subtitle: 'Run 2', notes: true }
    });
    expect(R.parseLink(R.buildLink('/u@x.org/home/a.tsv', spec)).spec).toEqual(spec);
  });
});

describe('figure, labels, lines and marks', () => {
  const T = R.parseTable('gene\tgroup\ta\tb\tlfc\tpadj\ng1\tx\t1\t10\t3\t0.0001\ng2\ty\t5\t-20\t-2\t0.001\ng3\tx\t9\t30\t0.1\t0.9\ng4\ty\t50\t400\t1.5\t0.00001\ng5\tx\t6\t20\t0.2\t0.5\n', 'x.tsv');
  const clean = (extra) => R.validateSpec(Object.assign({ recipe: 'scatter', cols: { x: 'a', y: 'b', label: 'gene' } }, extra), T).spec;

  test('figure size: a width is needed, numbers are kept within limits, the unit defaults to pixels', () => {
    expect(clean({ size: { width: 89, height: 60, unit: 'mm', dpi: 300 } }).size).toEqual({ width: 89, height: 60, unit: 'mm', dpi: 300 });
    expect(clean({ size: { width: 99999, unit: 'inches' } }).size).toEqual({ width: 4000, unit: 'px' });
    expect(clean({ size: { width: 1, unit: 'mm' } }).size).toEqual({ width: 50, unit: 'mm' });
    expect(clean({ size: { height: 300, dpi: 1200 } }).size).toBeUndefined();
    expect(clean({ size: { dpi: 600 } }).size).toEqual({ dpi: 600 });
    expect(clean({ text: { size: 99, nameLength: 3.6 } }).text).toEqual({ size: 16, nameLength: 8 });
  });

  test('labels, lines, marks and legend from a link are checked', () => {
    const many = [];
    for (let i = 0; i < 50; i++) many.push('g' + i);
    const s = clean({
      labels: { values: false, top: 999, names: many.concat(['g1', 5, null, '  ']) },
      lines: [{ axis: 'x', value: '2', label: '  cut-off ' }, { axis: 'z', value: 1 }, { axis: 'y', value: 'no' }, { axis: 'y', value: 0 },
        { axis: 'y', value: 1 }, { axis: 'y', value: 2 }, { axis: 'y', value: 3 }],
      marks: { pointSize: 99, opacity: 0, lineWidth: 'thick', glow: true },
      legend: 'sideways'
    });
    expect(s.labels.values).toBe(false);
    expect(s.labels.top).toBe(50);
    expect(s.labels.names.length).toBe(30);
    expect(s.lines).toEqual([{ axis: 'x', value: 2, label: 'cut-off' }, { axis: 'y', value: 0 }, { axis: 'y', value: 1 }, { axis: 'y', value: 2 }]);
    expect(s.marks).toEqual({ pointSize: 10, opacity: 0.1 });
    expect(s.legend).toBeUndefined();
    expect(clean({ legend: 'none' }).legend).toBe('none');
    expect(clean({ legend: 'top' }).legend).toBeUndefined();
    expect(clean({ labels: { top: 0 } }).labels).toBeUndefined();
  });

  test('reference lines only reach charts with a numeric axis for them', () => {
    const lines = [{ axis: 'x', value: 5 }, { axis: 'y', value: -1 }];
    const drawn = (spec) => R.shape(Object.assign({ lines }, spec), T).lines;
    expect(drawn({ recipe: 'scatter', cols: { x: 'a', y: 'b' } })).toEqual(lines);
    expect(drawn({ recipe: 'bar', cols: { label: 'gene', value: 'a' } })).toEqual([lines[0]]);
    expect(drawn({ recipe: 'box', cols: { value: 'a' } })).toEqual([lines[1]]);
    expect(drawn({ recipe: 'heatmap', cols: { label: 'gene', values: ['a', 'b'] } })).toEqual([]);
    expect(drawn({ recipe: 'histogram', cols: { value: 'a' }, opts: { logY: true } })).toEqual([lines[0]]);
  });

  test('what the editor offers follows the chart', () => {
    const use = (spec) => R.shape(spec, T).detailUse;
    expect(use({ recipe: 'scatter', cols: { x: 'a', y: 'b', label: 'gene' } })).toEqual({
      points: true, pointNames: true, barValues: false, lineWidth: false, legend: false, names: false, lines: ['x', 'y']
    });
    expect(use({ recipe: 'scatter', cols: { x: 'a', y: 'b' } }).pointNames).toBe(false);
    expect(use({ recipe: 'scatter', cols: { x: 'a', y: 'b', color: 'group' } }).legend).toBe(true);
    expect(use({ recipe: 'volcano', cols: { fc: 'lfc', p: 'padj' } }).legend).toBe(true);
    expect(use({ recipe: 'bar', cols: { label: 'gene', value: 'a' } })).toEqual({
      points: false, pointNames: false, barValues: true, lineWidth: false, legend: false, names: true, lines: ['x']
    });
    expect(use({ recipe: 'line', cols: { y: ['a', 'b'] } })).toEqual({
      points: false, pointNames: false, barValues: false, lineWidth: true, legend: true, names: true, lines: ['x', 'y']
    });
  });

  test('point labels: named points first, then the top; volcano by significance among the hits', () => {
    const v = (labels) => R.shape({ recipe: 'volcano', cols: { fc: 'lfc', p: 'padj', label: 'gene' }, labels }, T).pointLabels.map((p) => p.text);
    expect(v({ top: 2 })).toEqual(['g4', 'g1']);
    expect(v({ top: 50 })).toEqual(['g4', 'g1', 'g2']);
    expect(v({ names: ['G3', 'nobody'], top: 1 })).toEqual(['g3', 'g4']);
    expect(v({ names: ['g4'], top: 1 })).toEqual(['g4', 'g1']);
    expect(v(undefined)).toEqual([]);
    expect(R.shape({ recipe: 'volcano', cols: { fc: 'lfc', p: 'padj' }, labels: { top: 3 } }, T).pointLabels).toEqual([]);
  });

  test('point labels on a scatter plot: the furthest from the middle', () => {
    const m = R.shape({ recipe: 'scatter', cols: { x: 'a', y: 'b', label: 'gene' }, labels: { top: 1 } }, T);
    expect(m.pointLabels).toEqual([{ x: 50, y: 400, text: 'g4' }]);
    expect(R.shape({ recipe: 'bar', cols: { label: 'gene', value: 'a' }, labels: { top: 3 } }, T).pointLabels).toEqual([]);
  });

  test('the largest settings of every kind still fit in a link', () => {
    const names = [];
    for (let i = 0; i < 30; i++) names.push(String(i).repeat(60).slice(0, 100));
    const filters = [];
    for (let i = 0; i < R.MAX_FILTERS; i++) filters.push({ col: 'group', op: 'in', value: names });
    const series = [];
    for (let i = 0; i < 12; i++) series.push(['s'.repeat(190) + i, '#123456']);
    const spec = clean({
      filters,
      colors: { series, main: '#000000' },
      labels: { names, top: 50 },
      lines: [1, 2, 3, 4].map((v) => ({ axis: 'x', value: v, label: 'l'.repeat(40) })),
      text: { subtitle: 's'.repeat(200), caption: 'c'.repeat(500), size: 7, nameLength: 40, notes: true },
      axes: { x: { title: 't'.repeat(80), min: 0, max: 9, format: { style: 'plain', decimals: 2, suffix: ' percent' } }, y: { title: 't'.repeat(80) } },
      size: { width: 183, height: 120, unit: 'mm', dpi: 600 },
      marks: { pointSize: 3, opacity: 0.5, lineWidth: 2 },
      legend: 'right',
      title: 'T'.repeat(200)
    });
    expect(R.parseLink(R.buildLink('/u@x.org/home/a.tsv', spec)).spec).toEqual(spec);
  });
});

describe('colors', () => {
  const T = R.parseTable('gene\tgroup\ta\tb\tlfc\tpadj\ng1\tx\t1\t-2\t2\t0.001\ng2\ty\t3\t4\t-2\t0.001\ng3\tx\t5\t6\t0.1\t0.9\n', 'x.tsv');
  const check = (colors) => R.validateSpec({ recipe: 'bar', cols: { label: 'gene' }, colors }, T).spec.colors;

  test('only "#rrggbb" colors and known scale names are kept; anything else is dropped', () => {
    expect(check({
      main: '#AABBCC', up: 'red', down: 'url(javascript:alert(1))', scale: 'rainbow', diverging: 'purple_green', reverse: 'yes', extra: 1
    })).toEqual({ main: '#aabbcc', diverging: 'purple_green' });
    expect(check({ main: '#12345' })).toBeUndefined();
    expect(check({ main: '#123456"><script>' })).toBeUndefined();
    expect(check('blue')).toBeUndefined();
    expect(check({ scale: 'green', reverse: true })).toEqual({ scale: 'green', reverse: true });
  });

  test('series colors: name and color pairs, no repeats, a limit, and names that are object keys are just names', () => {
    const many = [];
    for (let i = 0; i < 40; i++) many.push(['s' + i, '#000000']);
    expect(check({ series: many }).series.length).toBe(12);
    expect(check({ series: [['a', '#111111'], ['a', '#222222'], ['b', 'blue'], ['', '#333333'], 'x', [5, '#444444'], ['constructor', '#555555']] }).series)
      .toEqual([['a', '#111111'], ['constructor', '#555555']]);
  });

  test('what can be colored follows the chart: one color, series, up and down, or a scale', () => {
    const use = (spec) => R.shape(spec, T).colorUse;
    expect(use({ recipe: 'bar', cols: { label: 'gene', value: 'a' } })).toEqual({ type: 'main' });
    expect(use({ recipe: 'histogram', cols: { value: 'a' } })).toEqual({ type: 'main' });
    expect(use({ recipe: 'scatter', cols: { x: 'a', y: 'b' } })).toEqual({ type: 'main' });
    expect(use({ recipe: 'stacked_bar', cols: { label: 'gene', values: ['a', 'b'] } })).toEqual({ type: 'series', names: ['a', 'b'] });
    expect(use({ recipe: 'line', cols: { y: ['a', 'b'] } })).toEqual({ type: 'series', names: ['a', 'b'] });
    expect(use({ recipe: 'scatter', cols: { x: 'a', y: 'b', color: 'group' } })).toEqual({ type: 'series', names: ['x', 'y'] });
    expect(use({ recipe: 'scatter', cols: { x: 'a', y: 'b', color: 'lfc' } })).toEqual({ type: 'scale', diverging: false });
    expect(use({ recipe: 'volcano', cols: { fc: 'lfc', p: 'padj' } })).toEqual({ type: 'updown' });
    expect(use({ recipe: 'heatmap', cols: { label: 'gene', values: ['a', 'b'] } })).toEqual({ type: 'scale', diverging: true });
    expect(use({ recipe: 'heatmap', cols: { label: 'gene', values: ['a'] } })).toEqual({ type: 'scale', diverging: false });
  });

  test('the model carries the chosen colors; volcano up and down change, not significant stays gray', () => {
    const m = R.shape({ recipe: 'volcano', cols: { fc: 'lfc', p: 'padj' }, colors: { up: '#f47230', down: '#6a4ce2' } }, T);
    expect(m.palette).toEqual({ Up: '#f47230', Down: '#6a4ce2', 'Not significant': '#b9b9b9' });
    expect(R.shape({ recipe: 'volcano', cols: { fc: 'lfc', p: 'padj' } }, T).palette.Up).toBe('#ec4647');
    expect(R.shape({ recipe: 'bar', cols: { label: 'gene' }, colors: { main: '#008a17' } }, T).colors).toEqual({ main: '#008a17' });
    expect(R.shape({ recipe: 'bar', cols: { label: 'gene' } }, T).colors).toEqual({});
  });

  test('setting and removing a series color by name', () => {
    const spec = { recipe: 'line', cols: { y: ['a', 'b'] } };
    expect(R.setSeriesColor(spec, 'a', '#FF0000')).toBe(true);
    expect(R.setSeriesColor(spec, 'b', '#00ff00')).toBe(true);
    expect(R.setSeriesColor(spec, 'a', '#0000ff')).toBe(true);
    expect(spec.colors).toEqual({ series: [['b', '#00ff00'], ['a', '#0000ff']] });
    expect(R.setSeriesColor(spec, 'b', 'green')).toBe(false);
    expect(R.setSeriesColor(spec, 'a', null)).toBe(true);
    expect(R.setSeriesColor(spec, 'b', null)).toBe(true);
    expect(spec.colors).toBeUndefined();
  });

  test('colors survive a link with filters', () => {
    const spec = R.validateSpec({
      recipe: 'stacked_bar', cols: { label: 'gene', values: ['a', 'b'] }, colors: { series: [['a', '#111111']], scale: 'gray' }, filters: [{ col: 'a', op: 'gt', value: 0 }]
    }, T).spec;
    expect(R.parseLink(R.buildLink('/u@x.org/home/a.tsv', spec)).spec).toEqual(spec);
  });

  test('how alike two colors look: same is 0, black and white far apart, near shades close', () => {
    expect(R.colorDistance('#257de0', '#257DE0')).toBe(0);
    expect(R.colorDistance('#000000', '#ffffff')).toBeCloseTo(100, 0);
    expect(R.colorDistance('#257de0', '#2a80e2')).toBeLessThan(15);
    expect(R.colorDistance('#257de0', '#f47230')).toBeGreaterThan(15);
    expect(R.colorDistance('#fffff0', '#ffffff')).toBeLessThan(15);
    expect(R.colorDistance('blue', '#ffffff')).toBe(Infinity);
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

describe('leaving out names that are numbers, and heatmap columns', () => {
  test('a clicked bar with a number for a name stays left out, by a condition the form offers', () => {
    const t = R.parseTable('taxid\tname\treads\n562\ta\t5\n570\tb\t9\n287\tc\t3\n', 'x.tsv');
    const spec = { v: 1, recipe: 'bar', cols: { label: 'taxid', value: 'reads' }, opts: {} };
    expect(R.leaveOut(spec, R.shape(spec, t).pickColumn, '562')).toBe(true);
    // the form replaces a condition it does not offer for the column
    expect(R.filterOps(R.findColumn(t, 'taxid')).map((o) => o.id)).toContain(spec.filters[0].op);
    expect(R.shape(spec, t).categories).toEqual(['570', '287']);
  });

  test('heatmapColumns names what is drawn: never the row names, one with "Columns from"', () => {
    const t = R.parseTable('id\tsite\ts1\ts2\n1\ta\t5\t6\n2\tb\t9\t1\n3\ta\t3\t2\n', 'x.tsv');
    const spec = (cols) => ({ v: 1, recipe: 'heatmap', cols, opts: {} });
    [{ label: 'id' }, { label: 'site' }, { label: 'id', values: ['s2'] }].forEach((cols) => {
      expect(R.heatmapColumns(spec(cols), t)).toEqual(R.shape(spec(cols), t).cols);
    });
    expect(R.heatmapColumns(spec({ label: 'id' }), t)).toEqual(['s1', 's2']);
    expect(R.heatmapColumns(spec({ label: 'id', group: 'site' }), t)).toEqual(['s1']);
    expect(R.heatmapColumns(spec({ label: 'id', group: 'site', values: ['s2', 's1'] }), t)).toEqual(['s2']);
  });
});

describe('the Copilot box in the editor', () => {
  const t = R.parseTable('gene\tfc\tp\tbase\ng1\t2\t0.01\t50\ng2\t-3\t0.001\t500\n', 'x.tsv');
  const spec = R.validateSpec({
    recipe: 'volcano',
    cols: { fc: 'fc', p: 'p', label: 'gene' },
    opts: { pCut: 0.01 },
    title: 'T',
    filters: [{ col: 'base', op: 'gt', value: 10 }],
    colors: { up: '#7b3294' },
    labels: { top: 5 },
    lines: [{ axis: 'y', value: 2 }],
    legend: 'bottom',
    marks: { opacity: 0.5 },
    text: { subtitle: 's' }
  }, t).spec;

  test('the settings as tool arguments: defaults left out, looks grouped', () => {
    expect(R.toolArguments(spec)).toEqual({
      chart: 'volcano',
      columns: { fc: 'fc', p: 'p', label: 'gene' },
      options: { pCut: 0.01 },
      title: 'T',
      filters: [{ col: 'base', op: 'gt', value: 10 }],
      colors: { up: '#7b3294' },
      labels: { top: 5 },
      lines: [{ axis: 'y', value: 2 }],
      appearance: { text: { subtitle: 's' }, legend: 'bottom', marks: { opacity: 0.5 } }
    });
    const stacked = R.validateSpec({ recipe: 'stacked_bar', cols: { label: 'gene', values: ['fc', 'base'] }, colors: { series: [['fc', '#112233']] } }, t).spec;
    expect(R.toolArguments(stacked)).toEqual({ chart: 'stacked_bar', columns: { label: 'gene', values: ['fc', 'base'] }, colors: { series: { fc: '#112233' } } });
    expect(R.editorContext('/public/u@x.org/home/x.tsv', stacked)).toContain('"path":"/u@x.org/home/x.tsv"');
  });

  test('the chart link and the words of an answer', () => {
    const link = 'https://www.bv-brc.org' + R.buildLink('/u@x.org/home/my file.tsv', spec);
    const answer = 'Done: the **up** genes are purple.\n\n[Volcano plot of x](<' + link + '>)';
    expect(R.chartLinkIn(answer)).toEqual({ path: '/u@x.org/home/my file.tsv', spec });
    expect(R.chartLinkIn('See [a](' + link + ').').spec).toEqual(spec);
    expect(R.plainAnswer(answer)).toBe('Done: the up genes are purple.');
    expect(R.chartLinkIn('There is no background setting.')).toBeNull();
    expect(R.chartLinkIn('https://www.bv-brc.org/view/Visualize/u@x.org/home/x.tsv')).toBeNull();
  });
});
