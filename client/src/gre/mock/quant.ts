import { COMPARISON_LABELS, type BankMaterial, type BankQuestion } from '../../../../shared/gre-bank.ts';

const content = (text: string) => ({ text, asset_ids: [] });
const workshops = 'quant-workshops';
const parcels = 'quant-parcels';

export const quantMaterials: BankMaterial[] = [
  {
    id: workshops, title: 'Bookings at a craft studio', source: [],
    content: content(`A studio offered three workshops. Each booking cost $12 for a member or $18 for a nonmember. All bookings were paid in full.

The figures below give the total bookings for each workshop and the percentage of its bookings made by members.

Ceramics — 80 bookings, 60% members
Weaving — 60 bookings, 75% members
Bookbinding — 100 bookings, 40% members`),
  },
  {
    id: parcels, title: 'Parcel deliveries over two days', source: [],
    content: content(`A depot delivered 500 parcels on Monday and 500 on Tuesday. Each parcel was classified as small or large, and each delivery was either on time or late.

For each day and size, the percentage given is the percentage of parcels in that group delivered late.

Monday
Small — 300 parcels, 4% late
Large — 200 parcels, 10% late

Tuesday
Small — 400 parcels, 6% late
Large — 100 parcels, 12% late`),
  },
];

function base(n: number, group: string, prompt: string, explanation: string, material?: string) {
  return {
    id: `quant-${n}`, number: `Q${n}`, group, section: 'quant' as const,
    prompt: content(prompt), explanation: content(explanation), material_ids: material ? [material] : [],
    source: [], answer_evidence: { kind: 'original' as const, source: [], note: 'LexiStep original practice question.' },
  };
}

function compare(n: number, group: string, premise: string, a: string, b: string,
  answer: keyof typeof COMPARISON_LABELS, explanation: string): BankQuestion {
  return {
    ...base(n, group, `${premise}\n\nQuantity A: ${a}\nQuantity B: ${b}`, explanation),
    type: 'quantitative_comparison', selection: { min: 1, max: 1 }, answer: [answer],
    options: Object.entries(COMPARISON_LABELS).map(([id, text], i) => ({ id, label: 'ABCD'[i], text })),
  };
}

function choice(n: number, group: string, prompt: string, choices: string[], key: string,
  explanation: string, material?: string): BankQuestion {
  const multiple = key.length > 1;
  const options = choices.map((text, i) => ({ id: `quant-${n}-${i}`, label: 'ABCDEFGH'[i], text }));
  return {
    ...base(n, group, prompt + (multiple ? ' Select all that apply.' : ''), explanation, material),
    type: multiple ? 'multiple_choice' : 'single_choice', selection: { min: 1, max: multiple ? choices.length : 1 },
    options, answer: options.filter(option => key.includes(option.label)).map(option => option.id),
  };
}

export const quantQuestions: BankQuestion[] = [
  // Quantitative reasoning, section 1
  compare(1, 'Algebra', '0 < x < 1', '(x + 1)²', '1 + 3x', 'b_greater',
    'Subtracting B from A gives x² − x = x(x − 1). The first factor is positive and the second is negative, so A is smaller.'),
  compare(2, 'Number Properties', 'The positive integer n has remainder 5 when divided by 8.',
    'The remainder when n² is divided by 16', '9', 'equal',
    'Write n = 8k + 5. Then n² = 64k² + 80k + 25. Both terms containing k are multiples of 16, and 25 leaves remainder 9.'),
  compare(3, 'Geometry', 'A rectangle has perimeter 26. Its side lengths are positive integers.',
    'The area of the rectangle', '36', 'cannot_determine',
    'Adjacent side lengths sum to 13. A 2 by 11 rectangle has area 22, whereas a 6 by 7 rectangle has area 42.'),
  compare(4, 'Statistics', 'Six distinct numbers have arithmetic mean 12 and median 11. The largest number is increased by 18.',
    'The new mean minus the new median', '3', 'a_greater',
    'The mean increases by 18/6 = 3, to 15. The middle two numbers do not change, so the median is still 11. The new mean exceeds the median by 4.'),

  choice(5, 'Algebra', 'At a theater, adult tickets cost $18 and youth tickets cost $11. A group paid $594 for 40 tickets of these two kinds. How many were adult tickets?',
    ['16', '18', '20', '22', '24'], 'D',
    'Forty youth tickets would cost $440. Each adult ticket adds $7 to that cost, so the number of adult tickets is (594 − 440)/7 = 22.'),
  choice(6, 'Geometry', 'The radius of a right circular cylinder is increased by 25% and its height is decreased by 20%. By what percent does its volume increase?',
    ['5%', '20%', '25%', '36%', '56.25%'], 'C',
    'Volume is πr²h. The ratio of new volume to old volume is (5/4)² × (4/5) = 5/4, an increase of 25%.'),
  choice(7, 'Number Properties', 'For which of the following values of n is 90n the square of an integer?',
    ['10', '20', '40', '60', '90', '150'], 'ACE',
    'Since 90 = 2 × 3² × 5, n must be 10 times a perfect square to make every prime exponent even. The qualifying values are 10, 40 and 90.'),
  choice(8, 'Rates', 'A cyclist rode the first half of a route at 12 miles per hour and the rest at 18 miles per hour, without stopping. What was the average speed, in miles per hour, for the entire route?',
    ['13.5', '14.4', '15', '15.6', '16.2'], 'B',
    'Choose a 72-mile route. The two 36-mile legs take 3 hours and 2 hours. The average speed is 72/5 = 14.4 miles per hour.'),
  choice(9, 'Probability and Counting', 'Two cards are drawn at random without replacement from seven cards numbered 1 through 7. What is the probability that the sum of their numbers is divisible by 3?',
    ['1/3', '5/14', '8/21', '3/7', '1/2'], 'A',
    'There are 21 unordered pairs. The pair {3, 6} works, as does each pairing of one card from {1, 4, 7} with one from {2, 5}. Thus 1 + 3 × 2 = 7 pairs work, giving 7/21 = 1/3.'),

  choice(10, 'Data Interpretation', 'How many nonmember bookings were made across the three workshops?',
    ['93', '100', '103', '105', '107'], 'E',
    'The nonmember counts are 80 × 0.40 = 32, 60 × 0.25 = 15 and 100 × 0.60 = 60. Their sum is 107.', workshops),
  choice(11, 'Data Interpretation', 'If Weaving accepted only additional nonmember bookings, how many would it need to accept for members to account for exactly 60% of its bookings?',
    ['10', '12', '15', '18', '20'], 'C',
    'Weaving has 60 × 0.75 = 45 member bookings. At a 60% member share, the total would be 45/0.60 = 75, or 15 additional bookings.', workshops),
  choice(12, 'Data Interpretation', 'Which statements about the original bookings are true?',
    ['Weaving earned more than $850.',
      'Ceramics earned equal amounts from members and nonmembers.',
      'Bookbinding accounted for more than half of all nonmember bookings.',
      'Bookbinding earned at least twice as much as Weaving.',
      'The mean revenue per booking across all workshops exceeded $14.'], 'BCE',
    'Ceramics earned 48 × $12 = $576 from members and 32 × $18 = $576 from nonmembers. Bookbinding had 60 of the 107 nonmember bookings. Weaving earned $810 and Bookbinding earned $1,560, less than twice $810. Total revenue was $3,522 for 240 bookings, averaging $14.675.', workshops),

  // Quantitative reasoning, section 2
  compare(13, 'Algebra', 'The distinct positive numbers a and b have sum 12.', 'ab', '36', 'b_greater',
    'Since a and b are distinct, (a − b)² > 0. But (a − b)² = (a + b)² − 4ab = 144 − 4ab. Thus ab < 36.'),
  compare(14, 'Coordinate Geometry', 'Two perpendicular lines in the coordinate plane have slopes m and n, where m < 0.',
    'm + n', '0', 'cannot_determine',
    'The slopes have product −1. With m = −2 and n = 1/2, the sum is negative. With m = −1/2 and n = 2, it is positive.'),
  compare(15, 'Geometry', 'Two sides of a triangle have lengths 7 and 10.',
    'The number of possible integer lengths for the third side', '12', 'a_greater',
    'The third length must be strictly between 10 − 7 and 10 + 7. The integers 4 through 16 give 13 possible lengths.'),
  compare(16, 'Statistics', 'List R is formed by replacing each number x in a list S of six numbers with 10 − 2x.',
    'The standard deviation of R', 'Twice the standard deviation of S', 'equal',
    'Each deviation from the mean is multiplied by −2. Squared deviations are multiplied by 4, so the standard deviation is multiplied by 2. This also holds if all six values are equal.'),

  choice(17, 'Algebra', 'The two roots of x² − kx + 36 = 0 are positive, and the larger exceeds the smaller by 5. What is k?',
    ['11', '13', '15', '17', '18'], 'B',
    'The roots have product 36 and sum k. The square of their sum is the square of their difference plus four times their product, so k² = 25 + 144 = 169. The sum is positive, hence k = 13.'),
  choice(18, 'Algebra', 'Which values of x satisfy both |x − 1| < 6 and x² ≥ 9?',
    ['−5', '−4', '−2', '1', '3', '6', '7'], 'BEF',
    'The first condition gives −5 < x < 7. The second requires x ≤ −3 or x ≥ 3. Among the choices, only −4, 3 and 6 meet both conditions.'),
  choice(19, 'Probability and Counting', 'Seven distinct talks are scheduled in a single sequence. Three are about biology and four are about art. If a particular art talk must be first and all three biology talks must be consecutive, how many schedules are possible?',
    ['24', '48', '72', '120', '144'], 'E',
    'After fixing the first talk, treat the biology talks as one block. The block and three remaining art talks can be arranged in 4! ways. Within the block there are 3! orders, for 4! × 3! = 144 schedules.'),
  choice(20, 'Coordinate Geometry', 'A circle with center (2, −1) passes through (5, 3). What is the length of the chord cut from the circle by the line y = 2?',
    ['4', '6', '8', '10', '12'], 'C',
    'The radius is √(3² + 4²) = 5. The center lies 3 units from the line, and the perpendicular from the center bisects the chord. Half the chord has length √(5² − 3²) = 4, so the chord has length 8.'),
  choice(21, 'Rates', 'At constant rates, pumps A and B can fill a tank individually in 6 hours and 10 hours, respectively. Both pumps start filling the empty tank together. After 90 minutes, A is turned off. How many more hours will B need to finish filling the tank?',
    ['3.75', '4.5', '5.5', '6', '7.5'], 'D',
    'In 1.5 hours the pumps fill 1.5 × (1/6 + 1/10) = 2/5 of the tank. Pump B needs (3/5) × 10 = 6 more hours.'),
  choice(22, 'Number Properties', 'Which expressions are divisible by 24 for every positive odd integer n?',
    ['n² − 1', 'n³ − n', '3(n² − 1)', '(n − 1)(n + 3)', 'n(n + 2)(n + 4)'], 'BC',
    'Of the even neighbors n − 1 and n + 1, one is divisible by 4, so their product is divisible by 8. Multiplying by 3 gives C. Multiplying by n gives B, a product of three consecutive integers that also includes a multiple of 3. At n = 3, the other expressions give 8, 12 and 105.'),
  choice(23, 'Percent Change', 'A price is increased by p percent and then reduced by p percent of the increased price. The final price is 91% of the original price. If 0 < p < 100, what is p?',
    ['9', '10', '18', '21', '30'], 'E',
    'The price multiplier is (1 + p/100)(1 − p/100) = 1 − (p/100)². Setting it equal to 0.91 gives (p/100)² = 0.09. The positive solution is p = 30.'),

  choice(24, 'Data Interpretation', 'Of all parcels delivered late over the two days, what fraction were large?',
    ['3/10', '4/9', '8/17', '1/2', '9/17'], 'C',
    'There were 20 + 12 = 32 late large parcels and 12 + 24 = 36 late small parcels. The required fraction is 32/(32 + 36) = 8/17.', parcels),
  choice(25, 'Data Interpretation', 'Suppose the late delivery rate for large parcels on Tuesday had equaled that for small parcels on Tuesday. With all other figures unchanged, what percentage of all deliveries over the two days would have been late?',
    ['6.0%', '6.2%', '6.4%', '6.6%', '6.8%'], 'B',
    'At 6%, only 6 of the 100 large parcels on Tuesday would have been late. Adding 12 and 20 from Monday and 24 small parcels from Tuesday gives 62 late deliveries out of 1,000, or 6.2%.', parcels),
  choice(26, 'Data Interpretation', 'Which statements are supported by the original delivery data?',
    ['The same number of large parcels were delivered late on each day.',
      'There were 12.5% more late deliveries on Tuesday than on Monday.',
      'More than 95% of all small parcels were delivered on time.',
      'Exactly 932 parcels were delivered on time over the two days.',
      'Fewer than half of the parcels delivered late on Monday were small.'], 'BDE',
    'Monday had 12 + 20 = 32 late deliveries and Tuesday had 24 + 12 = 36, a rise of 4/32 = 12.5%. Thus 932 deliveries were on time. Small parcels accounted for 12 of the 32 Monday delays. Late large counts differed (20 and 12), and only 664 of 700 small parcels, about 94.86%, were on time.', parcels),
  choice(27, 'Probability and Counting', 'How many integers from 1 through 100, inclusive, are divisible by exactly one of the numbers 4, 6 and 9?',
    ['28', '30', '32', '35', '39'], 'A',
    'The counts of multiples are 25, 16 and 11. The pairwise overlaps are the multiples of 12, 36 and 18, with counts 8, 2 and 5. Subtract twice each overlap to remove integers counted twice. Each multiple of all three now has weight −3, so add back 3 for each of the 2 multiples of 36. The count is 52 − 2 × 15 + 3 × 2 = 28.'),
];
