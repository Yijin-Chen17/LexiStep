import type { BankMaterial, BankQuestion } from '../../../../shared/gre-bank.ts';

const content = (text: string) => ({ text, asset_ids: [] });
const letters = 'ABCDEFGHI';

function passage(key: string, title: string, text: string): BankMaterial {
  return { id: `verbal-${key}`, title, source: [], content: content(text) };
}

const directories = passage('directories', 'Reading · The Port Selby directories',
  `Between 1870 and 1890 the number of independent dressmakers listed in Port Selby’s commercial directory fell by half. Historians have often treated this decline as a measure of the displacement of small producers by garment factories. Yet the publisher’s ledgers show that in 1881 the directory ceased to be compiled by canvassers who called at every house. Thereafter, a listing had to be purchased. The smallest workshops, many of them in private homes, had the least to gain from advertising beyond their neighborhoods.

The municipal needlework exhibition offers a useful check. Throughout the period its rules admitted only dressmakers who took orders on their own account, and entry was free. Of the exhibitors in 1878, nearly all appeared in that year’s directory. Of those in 1885, barely half did. The number exhibiting changed little. Participation in the exhibition was voluntary, however, and the committee had recently begun recruiting entrants in outlying districts.`);

const shade = passage('shade', 'Reading · A cooler street',
  `A city planted trees along alternating blocks of a long avenue. Several years later, thermometers fixed to lampposts registered a midday temperature two degrees lower on the planted blocks than on the others. The parks department credited the entire difference to cooling of the air by the trees.

An engineer pointed out that a thermometer in direct sunlight can grow warmer than the air around it. She placed a second thermometer, housed in a ventilated shield that excluded sunlight, beside each original instrument. During the next month, the original instruments again showed a midday difference of two degrees, while the shielded instruments showed a difference of only three tenths of a degree. At night the two sets of instruments agreed closely.

The engineer nevertheless cautioned against using the smaller figure to estimate the benefit to pedestrians. Like an exposed thermometer, a pedestrian can absorb radiant energy directly from the sun.`);

const lettersPassage = passage('letters', 'Reading · The letters in The Narrow House',
  `In the first edition of the novel The Narrow House, the letters that interrupt the narrative lack dates and signatures. The second edition supplies both, and for most of the past century editors have followed it. The novelist approved that edition, after all, and the additions spare a reader considerable labor. A recent editor, Imani Vale, has restored the unsigned letters, arguing that readers ought to share the protagonist’s uncertainty about who has betrayed her.

Vale’s case is strongest where the letters first appear. It becomes less compelling in the final chapter. There the protagonist rereads a letter, recognizes the hand, and acts on that recognition. The reader of the first edition, given no sample of the handwriting, must still guess. What the earlier text sustains at this point is a disparity in knowledge between character and reader. That disparity may well be artistically rewarding, but it calls for a different defense of Vale’s editorial decision.`);

const ferries = passage('ferries', 'Reading · The harbor pass',
  `Seeking to reduce car traffic across the harbor bridge, the city of Arden offered a free monthly ferry pass to a randomly selected half of the households in a waterfront district. Every household in the district had agreed in advance to log its bridge crossings for the month. Among households offered a pass, those that collected it made, on average, six fewer car crossings than those that declined it. The mayor announced that each pass distributed had eliminated six car trips.

The transit office proposed a different comparison. Including all households in each group, it found that households offered a pass made an average of two fewer car crossings than households receiving no offer. The office regarded this figure as a better estimate of the effect of offering the pass in the trial district.

Even that estimate, the office warned, might be a poor guide to the effect of a citywide offer. At present, most ferries depart with a few seats empty. A modest increase in demand could oblige some passengers to wait for a later sailing. The households most likely to abandon the ferry in response to a longer wait might include some that had been regular passengers before the trial.`);

export const verbalMaterials: BankMaterial[] = [directories, shade, lettersPassage, ferries];

function fields(n: number, group: string, prompt: string, choices: string[], answer: string, explanation: string) {
  return {
    id: `verbal-v${n}`, number: `V${n}`, group, section: 'verbal' as const,
    prompt: content(prompt), explanation: content(explanation),
    options: choices.map((text, i) => ({ id: letters[i], label: letters[i], text })),
    answer: [...answer], source: [], material_ids: [],
    selection: { min: answer.length, max: answer.length },
    answer_evidence: { kind: 'original' as const, source: [], note: 'LexiStep original practice question.' },
  };
}

function reading(n: number, material: BankMaterial, prompt: string, choices: string[], answer: string, explanation: string): BankQuestion {
  const multiple = answer.length > 1;
  return {
    ...fields(n, material.title, multiple ? prompt + ' Select all that apply.' : prompt, choices, answer, explanation),
    type: multiple ? 'multiple_choice' : 'single_choice',
    material_ids: [material.id], selection: { min: 1, max: multiple ? choices.length : 1 },
  };
}

type Three = [string, string, string];

function completion(n: number, prompt: string, blanks: [Three, Three] | [Three, Three, Three], answer: string, explanation: string): BankQuestion {
  return {
    ...fields(n, 'Verbal · Text completion', prompt, blanks.flat(), answer, explanation),
    type: 'text_completion', blanks: blanks.map((_, i) => [...letters.slice(i * 3, i * 3 + 3)]),
  };
}

function equivalence(n: number, sentence: string, choices: [...Three, ...Three], answer: string, explanation: string): BankQuestion {
  const prompt = 'Choose two words that complete the sentence and give it equivalent meanings.\n\n' + sentence;
  return { ...fields(n, 'Verbal · Sentence equivalence', prompt, choices, answer, explanation), type: 'sentence_equivalence' };
}

export const verbalQuestions: BankQuestion[] = [
  completion(1,
    'Reviewers lauded the grant for its (i) _____, since each laboratory could choose any equipment it liked. Yet equipment was the one resource the laboratories already possessed in (ii) _____. As a remedy for chronic understaffing, the grant was (iii) _____.',
    [['flexibility', 'frugality', 'predictability'], ['jeopardy', 'abundance', 'isolation'], ['indispensable', 'misdirected', 'overdue']],
    'AEH', 'Freedom to choose equipment explains the praise for flexibility. The laboratories already had ample equipment. Money restricted to such purchases could do little to address a shortage of staff.'),

  completion(2,
    'Far from (i) _____ a dispute over the age of the settlement, the excavation (ii) _____ it. Advocates of each chronology found a different layer of ash that seemed to confirm their dates.',
    [['publicizing', 'reviving', 'settling'], ['precluded', 'intensified', 'sidestepped']],
    'CE', 'Each camp gained evidence for its own chronology. The dispute therefore grew more intense, reversing the expectation, introduced by “far from,” that the evidence would settle it.'),

  completion(3,
    'The new catalogue seems (i) _____ at first glance, with a full page devoted to each object. Its treatment of provenance, however, is remarkably (ii) _____. The entire history of a vase’s ownership may be compressed into a single initial.',
    [['improvised', 'exhaustive', 'selective'], ['perfunctory', 'contentious', 'meticulous']],
    'BD', 'The space allotted to each object suggests thoroughness. Reducing an ownership history to an initial exemplifies the cursory, or perfunctory, treatment of that particular subject.'),

  reading(4, directories, 'The passage is primarily concerned with',
    ['identifying the districts in which garment factories first appeared',
      'defending the exhibition as a complete census of independent workers',
      'questioning what a decline in published listings can establish about a trade',
      'explaining why an exhibition committee expanded its recruiting efforts',
      'comparing the profitability of domestic workshops and factories'],
    'C', 'The change in how listings were obtained and the comparison with exhibitors both bear on the reliability of the directory as a measure of the trade. The passage leaves the actual extent of displacement open.'),

  reading(5, directories, 'Which features of the exhibition make its records useful for the author’s comparison?',
    ['Its entry rules identified people working independently.',
      'Its organizers drew participants from the same districts in every year.',
      'Its participants could enter without paying a fee.'],
    'AC', 'The eligibility rule identifies members of the trade in question. Free entry also avoids the particular financial barrier introduced by the directory. Recruitment expanded geographically, so B conflicts with the final sentence.'),

  reading(6, directories, 'Which finding would most directly weaken the author’s suggestion that the new listing policy contributed to the decline in directory entries?',
    ['The 1885 exhibition featured several new categories of garments.',
      'Some large factories advertised in newspapers as well as in the directory.',
      'The city’s population grew steadily throughout the two decades.',
      'Annual directories show that virtually the entire decline occurred before 1881.',
      'Several independent dressmakers hired assistants during the busiest season.'],
    'D', 'A policy introduced in 1881 cannot account for losses that had already occurred. The other findings do little to establish when independent dressmakers disappeared from the listings.'),

  equivalence(7,
    'The minister’s statement was so _____ that both proponents and opponents of the bill quoted it as an endorsement of their position.',
    ['categorical', 'equivocal', 'conciliatory', 'vehement', 'ambiguous', 'prescient'],
    'BE', 'The statement admits incompatible readings. Both “equivocal” and “ambiguous” convey this lack of clarity. A conciliatory statement might ease a dispute while leaving its meaning perfectly clear.'),

  equivalence(8,
    'With just three assumptions, the economist accounted for every pattern that had required a dozen assumptions in earlier models. Even her critics conceded that her explanation was unusually _____.',
    ['parsimonious', 'orthodox', 'provisional', 'economical', 'comprehensive', 'ingenious'],
    'AD', 'The contrast concerns the number of assumptions needed for the same explanatory reach. “Parsimonious” and “economical” both describe this sparing use of assumptions. “Comprehensive” concerns the range of phenomena explained.'),

  equivalence(9,
    'Hoping to _____ residents angered by the demolition, the council offered to rebuild the lost playground at its own expense.',
    ['mobilize', 'exonerate', 'placate', 'consult', 'vindicate', 'mollify'],
    'CF', 'The offer is a concession intended to ease anger. “Placate” and “mollify” both express that purpose. Exonerating or vindicating residents would concern blame or justification.'),

  reading(10, shade, 'What is the chief advantage of retaining the original instruments while testing the shielded ones?',
    ['It allows the two designs to be compared under the same weather conditions.',
      'It makes it possible to determine the age of the trees from temperature data.',
      'It ensures that all of the instruments receive equal amounts of direct sunlight.',
      'It eliminates the need to examine readings from unplanted blocks.',
      'It establishes the exact temperature pedestrians experience.'],
    'A', 'Simultaneous measurements rule out a change of weather between the original survey and the later test as the sole explanation for the discrepancy between instrument designs.'),

  reading(11, shade, 'Which observations support the engineer’s account of the two-degree difference?',
    ['The city chose alternating blocks for planting.',
      'Excluding direct sunlight reduced the difference measured at midday.',
      'The two instrument designs yielded similar readings at night.'],
    'BC', 'Both results fit the proposed mechanism. The readings diverge when direct sunlight can heat an exposed instrument and converge when sunlight is absent. The planting pattern alone says nothing about how the instruments respond to radiation.'),

  reading(12, shade, 'The engineer’s final caution depends on which distinction?',
    ['The difference between newly planted trees and mature trees',
      'The difference between average and maximum air temperature',
      'The difference between the needs of pedestrians and those of drivers',
      'The difference between conditions on two successive days',
      'The difference between air temperature and the heat a person receives from sunlight'],
    'E', 'Shade can reduce the radiant energy reaching a person even when the surrounding air is only slightly cooler. The smaller thermometer reading captures only the air-temperature component.'),

  completion(13,
    'The diarist’s reputation for (i) _____ rests on the severity of her judgments about her friends. About her own conduct she was considerably more (ii) _____, passing over in silence even incidents that had become public scandals.',
    [['discretion', 'candor', 'impartiality'], ['vindictive', 'forthcoming', 'reticent']],
    'BF', 'The unsparing judgments suggest frankness. Her silence about her own scandals reveals a contrasting reluctance to disclose information, or reticence.'),

  completion(14,
    'Because the museum presented each successive design as an (i) _____ on its predecessor, visitors could easily miss the (ii) _____ that marked the actual course of development. One supposedly obsolete hinge was (iii) _____ after its replacement repeatedly jammed.',
    [['improvement', 'infringement', 'imitation'], ['inevitability', 'uniformity', 'reversals'], ['reinstated', 'patented', 'discarded']],
    'AFG', 'The exhibit suggests steady progress. Returning to the old hinge when the new one failed illustrates a reversal. “Reinstated” means restored to use.'),

  completion(15,
    'In public the two mathematicians were (i) _____ about the proof, each insisting that the other deserved sole credit. Their private letters reveal an equally striking (ii) _____, with each claiming to have supplied every essential step.',
    [['incredulous', 'evasive', 'self-effacing'], ['diffidence', 'self-assertion', 'indecision']],
    'CE', 'Each publicly played down a personal contribution, then privately claimed full credit. The letters thus show self-assertion where the public remarks showed modesty.'),

  completion(16,
    'The mayor cited the absence of complaints as evidence of (i) _____ with the new fare system. Yet the sole means of registering a complaint was a form so (ii) _____ that even the city’s own clerks needed help completing it. The silence was therefore (iii) _____ evidence for the mayor’s claim.',
    [['dissatisfaction', 'contentment', 'familiarity'], ['convoluted', 'succinct', 'accessible'], ['compelling', 'independent', 'tenuous']],
    'BDI', 'The mayor interpreted silence as satisfaction. A form difficult even for clerks could deter dissatisfied riders from complaining. That alternative explanation makes the evidence tenuous, or weak.'),

  reading(17, lettersPassage, 'Which statement best describes the author’s position on Vale’s editorial decision?',
    ['The novelist’s approval of the second edition makes the decision indefensible.',
      'The decision may have merit even though the argument offered for it has limited reach.',
      'The decision is justified only if readers can identify every letter writer immediately.',
      'The decision is sound because it reduces the labor demanded of the reader.',
      'The decision makes the protagonist’s behavior in the last chapter fully intelligible.'],
    'B', 'The author finds Vale persuasive early in the novel and points to a possible artistic benefit later. The reservation concerns the adequacy of Vale’s explanation across the entire work.'),

  reading(18, lettersPassage, 'Which details does the passage give as reasons for the editorial preference that prevailed before Vale’s edition?',
    ['The novelist sanctioned the second edition.',
      'The identifying details in the second edition ease the task of reading.',
      'The first edition was unavailable to most twentieth-century editors.'],
    'AB', 'The first paragraph cites authorial approval and convenience for readers. It says nothing about the availability of copies of the first edition.'),

  reading(19, lettersPassage, 'Which change to the first edition would most directly address the difficulty the author identifies in Vale’s argument about the final chapter?',
    ['Listing the dates of all the letters in a chronology following the text',
      'Adding a preface that describes the novelist’s reasons for revising the letters',
      'Moving the unsigned letters to an appendix arranged by date of composition',
      'Reproducing the crucial letter alongside signed handwriting samples in the final chapter',
      'Identifying the author of the crucial letter in a footnote when it first appears'],
    'D', 'Matching handwriting would let readers make the discovery when the protagonist does, restoring the shared experience central to Vale’s defense. Identifying the writer at the outset would remove the earlier uncertainty altogether.'),

  equivalence(20,
    'The critic’s praise was distinctly _____. Every compliment in the review came with a reservation that substantially reduced its force.',
    ['effusive', 'perfunctory', 'qualified', 'extravagant', 'grudging', 'hedged'],
    'CF', 'The reservations explicitly limit the praise. “Qualified” and “hedged” both describe praise modified by caveats. “Grudging” would suggest reluctance, a motive the sentence does not establish.'),

  equivalence(21,
    'An unexpected clause in the lease made the proposed purchase of a second printing press _____, since the tenant already had unrestricted use of an identical, idle machine next door.',
    ['superfluous', 'imprudent', 'imperative', 'lucrative', 'redundant', 'unlawful'],
    'AE', 'The available press already meets the need. Both “superfluous” and “redundant” describe the unnecessary duplication. The clause gives the tenant access to equipment without prohibiting a purchase.'),

  equivalence(22,
    'Although the composer changed the orchestration with each rehearsal, she was _____ about the tempo, rejecting even the slightest departure from the stated speed.',
    ['coy', 'inflexible', 'fastidious', 'noncommittal', 'capricious', 'adamant'],
    'BF', 'Her refusal to permit any departure indicates an unyielding position. “Inflexible” and “adamant” convey that position. A fastidious musician might be extremely attentive to tempo yet willing to change it.'),

  equivalence(23,
    'A single unusually large donation can _____ the year-to-year fluctuations in a small charity’s receipts, making an otherwise modest swing appear dramatic.',
    ['obscure', 'stabilize', 'magnify', 'accentuate', 'explain', 'dampen'],
    'CD', 'A modest swing appears more pronounced after the donation. “Magnify” and “accentuate” both express this increase in prominence, whereas stabilizing or dampening the fluctuations would reduce it.'),

  reading(24, ferries, 'The most serious flaw in the mayor’s inference is that it overlooks the possibility that',
    ['the ferry and the bridge might both be used by a household on a single day',
      'some trips by car across the bridge might be shorter than a ferry journey',
      'the trial district might have better ferry access than most other districts',
      'a single pass might be used to make several trips in the course of a week',
      'households that collected passes would have driven less than those that declined even without the offer'],
    'E', 'Households chose whether to collect a pass. A preexisting tendency to use the ferry could account for some or all of the six-trip difference. Randomizing the offer did not randomize collection.'),

  reading(25, ferries, 'Why does the transit office include households that declined a pass in the group offered one?',
    ['To calculate the average number of trips taken on each pass',
      'To ensure that both groups contain the same number of regular ferry users',
      'To preserve the original random assignment when estimating the effect of the offer',
      'To demonstrate that declining a pass increases a household’s use of the bridge',
      'To exclude households that had previously used the ferry'],
    'C', 'The policy being evaluated is an offer. Keeping everyone in the group to which the household was assigned preserves the comparison created by randomization, including the possibility that some recipients will decline.'),

  reading(26, ferries, 'Which developments would support the particular concern the transit office raises about expanding the program?',
    ['During a larger trial, passengers frequently have to wait for a second ferry.',
      'Several households that declined the original offer report owning no car.',
      'Some longtime ferry users switch to driving when they can no longer count on boarding their usual sailing.'],
    'AC', 'The proposed mechanism links limited capacity to longer waits and then to a loss of existing passengers. A and C support those two steps. B bears on differences between households in the original trial.'),

  reading(27, ferries, 'Suppose precisely one third of the households offered a pass collected one. Which conclusion follows from the two average differences reported in the passage?',
    ['Households receiving no offer averaged the same number of car crossings as households that declined a pass.',
      'Households receiving no offer averaged four more car crossings than households that collected a pass.',
      'Households receiving no offer averaged two more car crossings than households that declined a pass.',
      'Households offered a pass averaged four fewer car crossings than households that declined a pass.',
      'Households offered a pass averaged six more car crossings than households that collected a pass.'],
    'A', 'Let the average for households that declined be d. Collectors averaged d − 6. Weighting those averages by two thirds and one third gives d − 2 for the offer group. The no-offer group averaged two more, which is d.'),
];
