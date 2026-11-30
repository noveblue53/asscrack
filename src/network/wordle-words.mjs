import { readFileSync } from 'node:fs';

const ANSWERS_RAW =
    'about above abuse actor acute admit adopt adult after again agent agree ahead alarm album alert ' +
    'alike alive allow alone along alter among anger angle angry apart apple apply arena argue arise ' +
    'array aside asset audio audit avoid award aware badly baker bases basic basis beach began begin ' +
    'begun being below bench billy birth black blame blind block blood board boost booth bound brain ' +
    'brand bread break breed brief bring broad broke brown build built buyer cable calif carry catch ' +
    'cause chain chair chart chase cheap check chest chief child china chose civil claim class clean ' +
    'clear click clock close coach coast could count court cover craft crash cream crime cross crowd ' +
    'crown curve cycle daily dance dated dealt death debut delay depth doing doubt dozen draft drama ' +
    'drawn dream dress drink drive drove dying eager early earth eight elite empty enemy enjoy enter ' +
    'entry equal error event every exact exist extra faith false fault fiber field fifth fifty fight ' +
    'final first fixed flash fleet floor fluid focus force forth forty forum found frame frank fraud ' +
    'fresh front fruit fully funny giant given glass globe going grace grade grand grant grass great ' +
    'green gross group grown guard guess guest guide happy harry heart heavy hence henry horse hotel ' +
    'house human ideal image index inner input issue japan jimmy joint jones judge known label large ' +
    'laser later laugh layer learn lease least leave legal level lewis light limit links lives local ' +
    'logic loose lower lucky lunch lying magic major maker march maria match maybe mayor meant media ' +
    'metal might minor minus mixed model money month moral motor mount mouse mouth movie music needs ' +
    'never newly night noise north noted novel nurse occur ocean offer often order other ought paint ' +
    'panel paper party peace peter phase phone photo piece pilot pitch place plain plane plant plate ' +
    'point pound power press price pride prime print prior prize proof proud prove queen quick quiet ' +
    'quite radio raise range rapid ratio reach react ready refer right rival river robin roger roman ' +
    'rough round route royal rural scale scene scope score sense serve seven shall shape share sharp ' +
    'sheet shelf shell shift shirt shock shoot short shown sight since sixth sixty sized skill sleep ' +
    'slide small smart smile smith smoke solid solve sorry sound south space spare speak speed spend ' +
    'spent split spoke sport staff stage stake stand start state steam steel stick still stock stone ' +
    'stood store storm story strip stuck study stuff style sugar suite super sweet table taken taste ' +
    'taxes teach teeth terry texas thank theft their theme there these thick thing think third those ' +
    'three threw throw tight times tired title today topic total touch tough tower track trade train ' +
    'treat trend trial tried tries truck truly trust truth twice under undue union unity until upper ' +
    'upset urban usage usual valid value video virus visit vital voice waste watch water wheel where ' +
    'which while white whole whose woman women world worry worse worst worth would wound write wrong ' +
    'wrote yield young youth ' +
    'amber ample angel ankle anvil apple apron arbor ardor armor aroma arrow arson asset atlas attic ' +
    'bacon badge bagel baker banjo barge basil basin batch baton bayou beach beard beast beech beefy ' +
    'belly below bench berry berth bevel bicep birch bison blade blame bland blank blast blaze bleak ' +
    'blend bless blimp blind blink bliss blitz bloat block blond blood bloom blown bluff blunt blurb ' +
    'blurt blush board boast bobby bogus booby boost booth booty booze bossy botch bough bound bowel ' +
    'boxer brace braid brain brake brand brash brass brave bravo brawl brawn bread break breed bribe ' +
    'brick bride brief brine bring brink briny brisk broad broil broke brood brook broom broth brown ' +
    'brunt brush brute buddy budge buggy bugle build built bulge bulky bully bunch bunny burly burnt ' +
    'burst bused bushy buyer bylaw cabin cable cacao cache cacti caddy cadet cagey cairn camel cameo ' +
    'canal candy canny canoe canon caper carat cargo carol carry carve caste catch cater catty caulk ' +
    'cause cavil cease cedar cello chafe chaff chain chair chalk champ chant chaos chard charm chart ' +
    'chase chasm cheap cheat check cheek cheer chess chest chick chide chief child chili chill chime ' +
    'china chirp chock choir choke chord chore chose chuck chump chunk churn chute cider cigar cinch ' +
    'circa civic civil clack claim clamp clang clank clash clasp class clean clear cleat cleft clerk ' +
    'click cliff climb cling clink cloak clock clone close cloth cloud clout clove clown cluck clued ' +
    'clump clung coach coast cobra cocoa colon color comet comfy comic comma conch condo conic coral ' +
    'corer corny couch cough could count coupe court coven cover covet covey cower coyly crack craft ' +
    'cramp crane crank crash crass crate crave crawl craze crazy creak cream credo creed creek creep ' +
    'creme crepe crept cress crest crick cried crier crime crimp crisp croak crock crone crony crook ' +
    'cross croup crowd crown crude cruel crumb crump crush crust crypt cubic cumin curio curly curry ' +
    'curse curve curvy cutie cyber cycle cynic daddy daily dairy daisy dally dance dandy datum daunt ' +
    'dealt death debar debit debug debut decal decay decor decoy decry defer deign deity delay delta ' +
    'delve demon demur denim dense depot depth derby deter detox deuce devil diary dicey digit dilly ' +
    'dimly diner dingo dingy diode dirge dirty disco ditch ditto ditty diver dizzy dodge dodgy dogma ' +
    'doing dolly donor donut dopey doubt dough dowdy dowel downer dozen draft drain drake drama drank ' +
    'drape drawl drawn dread dream dress dried drier drift drill drink drive droit droll drone drool ' +
    'droop dross drove drown druid drunk dryer dryly duchy ducky dummy dumpy dunce dusky dusty dutch ' +
    'duvet dwarf dwell dwelt dying eager eagle early earth easel eaten eater ebony eclat edict edify ' +
    'eerie egret eight eject eking elate elbow elder elect elegy elfin elide elite elope elude email ' +
    'embed ember emcee empty enact endow enema enemy enjoy ennui ensue enter entry envoy epoch epoxy ' +
    'equal equip erase erect erode error erupt essay ester ether ethic ethos etude evade event every ' +
    'evict evoke exact exalt excel exert exile exist expel extol extra exult eying fable facet faint ' +
    'fairy faith false fancy fanny farce fatal fatty fault fauna favor feast fecal feign fella felon ' +
    'femme femur fence feral ferry fetal fetch fetid fetus fever fewer fiber fibre ficus field fiend ' +
    'fiery fifth fifty fight filer filet filly filmy filth final finch finer first fishy fixer fizzy ' +
    'fjord flack flail flair flake flaky flame flank flare flash flask fleck fleet flesh flick flier ' +
    'fling flint flirt float flock flood floor flora floss flour flout flown fluff fluid fluke flume ' +
    'flung flunk flush flute flyer foamy focal focus foggy foist folio folly foray force forge forgo ' +
    'forte forth forty forum found foyer frail frame frank fraud freak freed freer fresh friar fried ' +
    'frill frisk fritz frock frond front frost froth frown froze fruit fudge fugue fully fungi funky ' +
    'funny furor furry fussy fuzzy gaffe gaily gamer gamma gamut gassy gaudy gauge gaunt gauze gavel ' +
    'gawky gayer gayly gazer gecko geeky geese genie genre ghost ghoul giant giddy gipsy girly girth ' +
    'given giver glade gland glare glass glaze gleam glean glide glint gloat globe gloom glory gloss ' +
    'glove glyph gnash gnome godly going golem golly gonad goner goody gooey goofy goose gorge gouge ' +
    'gourd grace grade graft grail grain grand grant grape graph grasp grass grate grave gravy graze ' +
    'great greed green greet grief grill grime grimy grind gripe groan groin groom grope gross group ' +
    'grout grove growl grown gruel gruff grunt guard guava guess guest guide guild guile guilt guise ' +
    'gulch gully gumbo gummy guppy gusto gusty gypsy habit hairy halve handy happy hardy harem harpy ' +
    'harry harsh haste hasty hatch hater haunt haute haven havoc hazel heady heard heart heath heave ' +
    'heavy hedge hefty heist helix hello hence heron hilly hinge hippo hippy hitch hoard hobby hoist ' +
    'holly homer honey honor horde horny horse hotel hotly hound house hovel hover howdy human humid ' +
    'humor humph humus hunch hunky hurry husky hussy hutch hydro hyena hymen hyper icily icing ideal ' +
    'idiom idiot idler idyll igloo iliad image imbue impel imply inane inbox incur index inept inert ' +
    'infer ingot inlay inlet inner input inter intro ionic irate irony islet issue itchy ivory jaunt ' +
    'jazzy jelly jerky jetty jewel jiffy joint joist joker jolly joust judge juice juicy jumbo jumpy ' +
    'junta junto juror kappa karma kayak kebab khaki kinky kiosk kitty knack knave knead kneed kneel ' +
    'knelt knife knock knoll known koala krill label labor laden ladle lager lance lanky lapel lapse ' +
    'large larva lasso latch later lathe latte laugh layer leach leafy leaky leant leapt learn lease ' +
    'leash least leave ledge leech leery lefty legal leggy lemon lemur leper level lever libel liege ' +
    'light liken lilac limbo limit linen liner lingo lipid lithe liver livid llama loamy loath lobby ' +
    'local locus lodge lofty logic login loopy loose lorry loser louse lousy lover lower lowly loyal ' +
    'lucid lucky lumen lumpy lunar lunch lunge lupus lurch lurid lusty lying lymph lynch lyric macaw ' +
    'macho macro madam madly mafia magic magma maize major maker mambo mamma mammy manga mange mango ' +
    'mangy mania manic manly manor maple march marry marsh mason masse match matey mauve maxim maybe ' +
    'mayor mealy meant meaty mecca medal media medic melee melon mercy merge merit merry metal meter ' +
    'metro micro midge midst might milky mimic mince miner minim minor minty minus mirth miser missy ' +
    'mocha modal model modem mogul moist molar moldy money month moody moose moral moron morph mossy ' +
    'motel motif motor motto moult mound mount mourn mouse mouth mover movie mower mucky mucus muddy ' +
    'mulch mummy munch mural murky mushy music musky musty myrrh nadir naive nanny nasal nasty natal ' +
    'naval navel needy neigh nerdy nerve never newer newly nicer niche niece night ninja ninny ninth ' +
    'noble nobly noise noisy nomad noose north nosey notch novel nudge nurse nutty nylon nymph oaken ' +
    'obese occur ocean octal octet odder oddly offal offer often olden older olive ombre omega onion ' +
    'onset opera opine opium optic orbit order organ other otter ought ounce outdo outer outgo ovary ' +
    'ovate overt ovine ovoid owing owner oxide ozone paddy pagan paint paler palsy panel panic pansy ' +
    'papal paper parer parka parry parse party pasta paste pasty patch patio patsy patty pause payee ' +
    'payer peace peach pearl pecan pedal penal pence penne penny perch peril perky pesky pesto petal ' +
    'petty phase phone phony photo piano picky piece piety piggy pilot pinch piney pinky pinto piper ' +
    'pique pitch pithy pivot pixel pixie pizza place plaid plain plait plane plank plant plate plaza ' +
    'plead pleat plied plier pluck plumb plume plump plunk plush poesy point poise poker polar polka ' +
    'polyp pooch poppy porch poser posit posse pouch pound pouty power prank prawn preen press price ' +
    'prick pride pried prime primo print prior prism privy prize probe prone prong proof prose proud ' +
    'prove prowl proxy prude prune psalm pubic pudgy puffy pulpy pulse punch pupal pupil puppy puree ' +
    'purer purge purse pushy putty pygmy quack quail quake qualm quark quart quash quasi queen queer ' +
    'quell query quest queue quick quiet quill quilt quirk quite quota quote quoth rabbi rabid racer ' +
    'radar radii radio rainy raise rajah rally ralph ramen ranch randy range rapid rarer raspy ratio ' +
    'ratty raven rayon razor reach react ready realm rearm rebar rebel rebus rebut recap recur recut ' +
    'reedy refer refit regal rehab reign relax relay relic remit renal renew repay repel reply rerun ' +
    'reset resin retch retro retry reuse revel revue rhino rhyme rider ridge rifle right rigid rigor ' +
    'rinse ripen riper risen riser risky rival river rivet roach roast robin robot rocky rodeo roger ' +
    'rogue roomy roost rotor rouge rough round rouse route rover rowdy rower royal ruddy ruder rugby ' +
    'ruler rumba rumor rupee rural rusty sadly safer saint salad sally salon salsa salty salve salvo ' +
    'sandy saner sappy sassy satin satyr sauce saucy sauna saute savor savoy savvy scald scale scalp ' +
    'scaly scamp scant scare scarf scary scene scent scion scoff scold scone scoop scope score scorn ' +
    'scour scout scowl scram scrap scree screw scrub scrum scuba sedan seedy segue seize semen sense ' +
    'sepia serif serum serve setup seven sever sewer shack shade shady shaft shake shaky shale shall ' +
    'shalt shame shank shape shard share shark sharp shave shawl shear sheen sheep sheer sheet sheik ' +
    'shelf shell shied shift shine shiny shire shirk shirt shoal shock shone shook shoot shore shorn ' +
    'short shout shove shown showy shrew shrub shrug shuck shunt shush shyly siege sieve sight sigma ' +
    'silky silly since sinew singe siren sissy sixth sixty skate skier skiff skill skimp skirt skulk ' +
    'skull skunk slack slain slang slant slash slate slave sleek sleep sleet slept slice slick slide ' +
    'slime slimy sling slink sloop slope slosh sloth slump slung slunk slurp slush slyly smack small ' +
    'smart smash smear smell smelt smile smirk smite smith smock smoke smoky smote snack snail snake ' +
    'snaky snare snarl sneak sneer snide sniff snipe snoop snore snort snout snowy snuck snuff soapy ' +
    'sober soggy solar solid solve sonar sonic sooth sooty sorry sound south sower space spade spank ' +
    'spare spark spasm spawn speak spear speck speed spell spelt spend spent sperm spice spicy spied ' +
    'spiel spike spiky spill spilt spine spiny spire spite splat split spoil spoke spoof spook spool ' +
    'spoon spore sport spout spray spree sprig spunk spurn spurt squad squat squib stack staff stage ' +
    'staid stain stair stake stale stalk stall stamp stand stank stare stark start stash state stave ' +
    'stead steak steal steam steed steel steep steer stein stern stick stiff still stilt sting stink ' +
    'stint stock stoic stoke stole stomp stone stony stood stool stoop store stork storm story stout ' +
    'stove strap straw stray strip strut stuck study stuff stump stung stunk stunt style suave sugar ' +
    'suite sulky sully sumac sunny super surer surge surly sushi swami swamp swarm swash swath swear ' +
    'sweat sweep sweet swell swept swift swill swine swing swirl swish swoon swoop sword swore sworn ' +
    'swung synod syrup tabby table taboo tacit tacky taffy taint taken taker tally talon tamer tango ' +
    'tangy taper tapir tardy tarot taste tasty tatty taunt tawny teach teary tease teddy teeth tempo ' +
    'tenet tenor tense tenth tepee tepid terra terse testy thank theft their theme there these theta ' +
    'thick thief thigh thing think third thong thorn those three threw throb throw thrum thumb thump ' +
    'thyme tiara tibia tidal tiger tight tilde timer timid tipsy titan tithe title toast today toddy ' +
    'token tonal tonga tonic tooth topaz topic torch torso torus total totem touch tough towel tower ' +
    'toxic toxin trace track tract trade trail train trait tramp trash trawl tread treat trend triad ' +
    'trial tribe trice trick tried tripe trite troll troop trope trout trove truce truck truer truly ' +
    'trump trunk truss trust truth tryst tubal tuber tulip tulle tumor tunic turbo tutor twang tweak ' +
    'tweed tweet twice twine twirl twist twixt tying udder ulcer ultra umbra uncle uncut under undid ' +
    'undue unfed unfit unify union unite unity unlit unmet unset untie until unwed unzip upper upset ' +
    'urban urine usage usher using usual usurp utile utter vague valet valid valor value valve vapid ' +
    'vapor vault vaunt vegan venom venue verge verse verso verve vicar video vigil vigor villa vinyl ' +
    'viola viper viral virus visit visor vista vital vivid vixen vocal vodka vogue voice voila vomit ' +
    'voter vouch vowel vying wacky wafer wager wagon waist waive waltz warty waste watch water waver ' +
    'waxen weary weave wedge weedy weigh weird welch welsh wench whack whale wharf wheat wheel whelp ' +
    'where which whiff while whine whiny whirl whisk white whole whoop whose widen wider widow width ' +
    'wield wight willy wimpy wince winch windy wiser wispy witch witty woken woman women woody wooer ' +
    'wooly woozy wordy world worry worse worst worth would wound woven wrack wrath wreak wreck wrest ' +
    'wring wrist write wrong wrote wrung wryly yacht yearn yeast yield young youth zebra zesty zonal';

const EXTRA_VALID_RAW =
    'aahed aalii aargh aback abase abash abate abbey abbot abeam abele abets abhor abide abler abmho ' +
    'abode abohm aboil aboon abort about above abuse abuzz abysm abyss acari acerb aceta ached aches ' +
    'achoo acids acidy acing acini ackee acmes acmic acned acnes acock acold acorn acred acres acrid ' +
    'acted actin actor acute adages adagio adapt adbot addax added adder addle adeem adept adieu ' +
    'adios adits adman admen admin admit adnex adobe adobo adopt adore adorn adown adoze adsum ' +
    'adult adunc adust adyta adzed adzes aecia aedes aegis aeons aerie afars affix afire afoot afoam ' +
    'afore afoul after again agape agars agate agave agaze agent agers agger aggie aggro agila ' +
    'agile aging agios agism agist agita aglee aglet agley aglow agmas agone agons agony agora ' +
    'agree agria agues ahead ahedd ahint ahold ahull aided aider aides ailed aimed aimer aired airer ' +
    'airns airth airts aisle aitch aiver ajiva ajuga akela akene alack alamo aland alane alang alans ' +
    'alant alaps alarm alary alate albas album alcid alder aldol aldrs alecs alefs aleph alert ' +
    'alfas algae algal algas algid algin algor algum alias alibi alien alifs align alike aline ' +
    'alist alive aliyah aliyot alkyd alkyl allay allee alley allis allod allot allow alloy allys ' +
    'almah almas almeh almes almug aloes aloft aloha aloin alone along aloof aloud alpha altar ' +
    'alter altho altos alula alums alway amahs amain amass amaze amber ambit amble ambry ameba ' +
    'ameer amend amens ament amias amice amici amide amido amids amies amiga amigo amine amino ' +
    'amins amirs amiss amity ammos amnia amnic amnio amoks amole among amort amour amped ample ' +
    'amply amuck amuse amyls ancho ancon andro anear anele anent angas angel anger angle anglo ' +
    'angry angst anile anima anime animo anion anise ankhs ankle ankus anlas annal annas annex ' +
    'annoy annul anoas anode anole anomy ansae antae antas anted antes antic antis antra antre ' +
    'antsy anvil anyon aorta apace apart apeak apeek apers apery aphid aphis apian aping apish ' +
    'apnea apods aport appal appel apple apply apres apron apses apsis apter aptly aquae aquas ' +
    'araks arame arbor arced arcus ardeb ardor areae areal areas areca areic arena arene arepa ' +
    'arete argal argil argle argol argon argot argue argus arhat arias ariel arils arise arles ' +
    'armed armer armet armor arose arpen arrah arras array arris arrow arses arsis arson artal ' +
    'artel artsy arums arval arvos aryls asana ascot ascus asdic ashed ashen ashes aside asked ' +
    'asker askew askoi askos aspen asper aspic aspis assai assay asses asset aster astir asura ' +
    'aswim ataps atilt atlas atman atmas atoll atoms atomy atone atony atopy atria atrip attar ' +
    'attic audad audio audit auger aught augur aulic aunts aunty aurae aural auras aurei aures ' +
    'auric auris aurum autos auxes auxim avail avant avast avens avers avert avgas avian avion ' +
    'aviso avoid avows await awake award aware awash awful awing awned awner awoke awols axels ' +
    'axial axile axils axing axiom axion axite axled axles axman axmen axone axons ayah ayahs ' +
    'ayins azans azide azido azine azlon azoia azole azons azote azoth azuki azure ' +
    'baaed baals babas babel babes babka baboo babul babus bacca backs bacon baddy badge badly ' +
    'baffs baffy bagel baghs bagie baggy bahts bails bairn baith baits baize baked baker bakes ' +
    'balas balds baldy baled baler bales balks balky balls bally balms balmy balsa banal banco ' +
    'banda bands bandy baned banes bangs banjo banks banns banty barbe barbs barde bardo bards ' +
    'bardy bared barer bares barfs barge baric barks barky barms barmy barns barny baron barre ' +
    'barry barye basal based baser bases basic basil basin basis basks bason basse bassi basso ' +
    'bassy baste basts batch bated bates bathe baths batik baton batts battu batty bauds baulk ' +
    'bawds bawdy bawls bawty bayed bayer bayou bazar bazoo beach beads beady beaks beaky beams ' +
    'beamy beano beans beard bears beast beats beaus beaut beaux bebop becap becks bedel bedew ' +
    'bedim beech beedi beefs beefy beeps beers beery beets befit befog began begat beget begin ' +
    'begot begum begun beige beigy being belay belch belga belie belle bells belly below belts ' +
    'bemas bemix bench bends bendy benes benni benny bento bents beret bergs berme berms berry ' +
    'berth beryl beses beset besom besot bests betas betel beths beton betta bevel bezel bhang ' +
    'bhoot bhuts biali bialy bibbs bibes bible bices bicep biddy bided bider bides bidis bield ' +
    'biers biffs biffy bifid biggy bight bigly bigos bigot bijou biked biker bikes bikie bilbo ' +
    'biles binge bingo binit bints biome biont biota biped bipod birch birds birks birle birls ' +
    'biros birrs birse birth bises bisks bison bitch biter bites bitsy bitts bitty blabs black ' +
    'blade blads blaff blags blahs blain blame blams bland blank blare blase blast blate blats ' +
    'blawn blaws blaze bleak blear bleat blebs bleed bleep blend blent bless blest blets blimp ' +
    'blimy blind blini blink blips bliss blite blitz bloat blobs block blocs blogs bloke blond ' +
    'blood bloom bloop blots blown blows blowy blubs blued bluer blues bluet bluey bluff blunt ' +
    'blurb blurs blurt blush blype board boars boart boast boats bobby bocce bocci boche bocks ' +
    'boded bodes boffo boffs bogan bogey boggy bogie bogle bogus bohea bohos boils boing boink ' +
    'boite bolars bolas bolds boles bolls bolos bolts bolus bomas bombe bombs bonce bonds boned ' +
    'boner bones boney bongo bongs bonks bonne bonny bonus bonze boobs booby boody booed boogy ' +
    'books booms boomy boons boors boost booth boots booty booze boozy borak boral boras borax ' +
    'bored borer bores boric borks borne boron borts borty bortz bosks bosky bosom boson bossy ' +
    'bosun botch botel bothy botts bough boule bound bourg bourn bouse bousy bouts bovid bowed ' +
    'bowel bower bowls bowse boxed boxer boxes boyar boyla boyos bozos brace brach brack bract ' +
    'brads braes brags braid brail brain brake braky brand brank brans brant brash brass brats ' +
    'brava brave bravo brawl brawn braws braxy brays braza braze bread break bream brede breed ' +
    'brees brens brent breve brews briar bribe brick bride brief brier bries brigs brill brims ' +
    'brine bring brink brins briny brios brisk briss brith brits britt broad brock broil broke ' +
    'brome bromo bronc brood brook broom broos brose brosy broth brown brows brugh bruin bruit ' +
    'brume brung brunt brush brusk brute bruts bubal bubba bubby bubus bucko bucks buddy budge ' +
    'buffi buffo buffs buffy buggy bugle buhls buhrs build built bulbs bulge bulgy bulks bulky ' +
    'bulla bulls bully bumfs bumph bumps bumpy bunas bunch bunco bunds bundt bungs bunko bunks ' +
    'bunns bunny bunts bunya buoys buran buras burbs burds buret burgh burgs burin burka burke ' +
    'burls burly burns burnt burps burqa burrs burry bursa burse burst busby bused buses bushy ' +
    'busks busts busty butch buteo butes butle butts butty butut butyl buxom buyer bwana bylaws ' +
    'byres byrls byssi bytes byway ' +
    'crane crate crone slate stare roate soare salet irate orate raise arise trace least stale ' +
    'steal tears rates tales later alter alert adieu audio ouija ' +
    // Common C-Z 5-letter guesses (plurals, past tenses, verbs, nouns, adjectives)
    'cakes calls camps cards cares cases cells cents chats chips cites clubs coals coats codes coins ' +
    'comes cooks cools copes cores costs could coups coves crabs crews crops crows cubes cures curls ' +
    'cutes cycles dares dates deals deans debts decks deeds deems deeps desks dials dices diets dimes ' +
    'dines dirts discs disks dives docks dolls domes doors doses doubts doves downs drags draws drips ' +
    'drops drugs drums ducks duels dukes dumps dunes dusts duties earns earth eases edges edits elms ' +
    'emits ends epics erases euros evils exams exits faces facts fades fails fairs falls famed fares ' +
    'farms fasts fates fears feeds feels files fills films finds fines fires firms fives fixed fixes ' +
    'flags flaps flats flaws fleas flees flips flocks floods flows foams folds folks fonds foods fools ' +
    'foots fords forks forms forts fouls found fours foxes frames frees frogs fronts frosts fuels fulls ' +
    'funds funny fuses gains games gangs gates gazes gears genes germs gifts girls gives glade glares ' +
    'glass glows glues goals goats going golds goods graces grades grains grams grants grapes graphs ' +
    'grasp grass grates graves grays great greed green greets grids griefs grills grinds grips groans ' +
    'grooms groups grows guards guesses guests guides guilds guilts guitars gums gusts guys habits ' +
    'hails hairs halfs halls halts hands hangs harms harps hates hauls hawks heads heals heaps hears ' +
    'heart heats heavy heels heirs helds hells helms helps herbs herds heros hides highs hikes hills ' +
    'hints hires holds holes homes hoods hooks hoops hopes horns horse hosts hours house hovers howls ' +
    'hubs hulls humps hunts hurts husks hymns icons ideal ideas idols igloo image imams index indie ' +
    'inner input irons issue items jails jams jeans jeers jells jerks jests jewels joins joint jokes ' +
    'jolts judge juice jumps junks juries keeps kicks kills kinds kings kiosks kites knees knits knobs ' +
    'knots knows labels laces lacks lakes lambs lamps lands lanes lasts lates laughs lawns layers leads ' +
    'leafs leaks leans leaps learn lease least leave ledges leers lefts legals lemons lends levels ' +
    'liars libels licks lids lifts lights likes limbs limits lines lingers links lions lists lives ' +
    'loads loans lobes local locks lodges lofts logics logos loins longs looks looms loops loose lords ' +
    'loses losses lotions lotus louds loves lowers lucks lumps lunch lungs lures lurks lusts lutes ' +
    'macaw macho macro madams mades magic maids mails mains maize major makes males malls malts mamas ' +
    'manes mango mania manors maple march mares marks marry marsh masks masts match mates maths mauls ' +
    'maxims mayors meals means meats medals media medic meets melts memos mends menus mercy merges ' +
    'merit merry mesas messy metal meter metro micro midst might miles milks mills mimics minds mines ' +
    'minis minor mints minus mirth mists miter mixes moans moats mobs mocks modal model modem modes ' +
    'molds moles molts moms money monks month moods moons moors moose mopes moral mores morns morph ' +
    'mossy motel moths motif motor motto molds mounds mounts mourn mouse mouth moved mover moves movie ' +
    'mowers mucks muds muffs mugs mules mulls mumps murals murky mushy music musks musts mutes myths ' +
    'nails naked names nanny naps nasal nasty natal naval navels near nears necks needs nerves nests ' +
    'never newer newly newsy niche nicks niece night ninja ninth noble nobly nods noise noisy nomad ' +
    'nooks noons noose norms north noses notch noted notes nouns novel nudes nudge nulls numbs nurse ' +
    'nutty nylon nymph oaken oasis oaths obese obeys object occur ocean octal octet odder oddly odors ' +
    'offal offer often ogres oiled oiler okays olden older olive omega omens omits onion onset opens ' +
    'opera opine opium optic orals orbit order organ other otter ought ounce outdo outer outgo ovals ' +
    'ovary ovens overt ovoid owing owned owner oxide ozone paces packs pacts paddy fades pages pails ' +
    'pains paint pairs paler pales palms palsy panel panes panic pansy pants papal paper parks parts ' +
    'party pasta paste pasty patch paths patio patsy patty pause paved paves pawns payed payee payer ' +
    'peace peach peaks peals pears peas peat pecan pedal peeks peels peeps peers penal pence penne ' +
    'penny perch perks perky pests pesto petal petty phase phone phony photo piano picks piece piety ' +
    'piggy pikes piled piles pills pilot pinch pines piney pings pinky pinto pints pipes pique pitch ' +
    'pithy pivots pixel pixie pizza place plaid plain plait plane plank plans plant plate plays plaza ' +
    'plead pleas pleat plied plies plods plops plots plows ploys pluck plugs plumb plume plump plums ' +
    'plunk plush poach pods poems poesy poets point poise poked poker pokes polar poles polls polos ' +
    'polyp ponds pooch pools poops poor popes poppy porch pored pores porks ports posed poser poses ' +
    'posit posse posts pouch pound pours pouts pouty power prams prank prawn prays preen prefs preps ' +
    'press preys price prick pride pried pries prime primo print prior prism privy prize probe prods ' +
    'proms prone prong proof props prose proud prove prowl prows proxy prude prune psalm pubs puffs ' +
    'puffy pulls pulps pulpy pulse pumps punch punts pupal pupil pupils puppy puree purer purrs purse ' +
    'pushy putts putty pygmy quads quack quail quake qualm quark quart quash quasi queen queer quell ' +
    'query quest queue quick quiet quill quilt quips quirk quite quits quota quote quoth rabbi rabid ' +
    'raced racer races racks radar radii radio raids rails rains rainy raise rajah rakes rally ralph ' +
    'ramen ramps ranch randy range rangy ranks rants rapid rarer rasps raspy rated rater rates ratio ' +
    'ratty raved raven raves rawer rayon razed razes razor reach react reads ready realm reams reaps ' +
    'rearm rears rebar rebel rebus rebut recap recut reeds reedy reefs reeks reels refer refit regal ' +
    'rehab reign reins relax relay relic remit renal rends renew rents repay repel reply rerun reset ' +
    'resin rests retch retro retry reuse revel revue rhino rhyme riced rices ricks rider rides ridge ' +
    'rifle rifts right rigid rigor rinds rings rinks rinse riots ripen riper rises risen riser risks ' +
    'risky rites rival river rivet roach roads roams roars roast robed robes robin robot rocks rocky ' +
    'rodeo roger rogue roles rolls roman romps roofs rooks rooms roomy roost roots roped ropes roses ' +
    'rosin rotor rouge rough round rouse route roved rover roves rowdy rowed rower royal rubes ruble ' +
    'ruddy ruder rugbys rugs ruined ruins ruled ruler rules rumba rumor rumps runes rungs runts rupee ' +
    'rural rusts rusty sables sacks sadly safer safes sagas sages saint salad sales sally salon salsa ' +
    'salts salty salve salvo sands sandy saner sappy sassy satin satyr sauce saucy sauna saute saved ' +
    'saver saves savor savoy savvy sawed saws sayed scabs scald scale scalp scaly scamp scams scans ' +
    'scant scare scarf scars scary scene scent scion scoff scold scone scoop scope score scorn scour ' +
    'scout scowl scram scrap scree screw scrub scrum scuba seals seams seamy sears seats sects sedan ' +
    'seeds seedy seeks seems seeps seers segue seize sells semen sends sense sepia serif serum serve ' +
    'setup seven sever sewed sewer shacks shade shady shaft shake shaky shale shall shalt shame shank ' +
    'shape shard share shark sharp shave shawl shear sheds sheen sheep sheer sheet sheik shelf shell ' +
    'shied shies shift shims shine shins shiny ships shire shirk shirt shoal shock shoes shone shook ' +
    'shoot shops shore shorn short shots shout shove shown shows showy shred shrew shrub shrug shuck ' +
    'shuns shunt shush shuts shyly sides siege sieve sighs sight sigma signs silks silky silly silos ' +
    'silts since sinew singe sings sinks siren sirs sissy sites sixth sixty sized sizes skate skeet ' +
    'skews skids skier skies skiff skill skimp skims skins skips skirt skits skulk skull skunk slabs ' +
    'slack slags slams slang slant slaps slash slate slats slave slays sleds sleek sleep sleet slept ' +
    'slice slick slide slime slimy sling slink slips slits slobs slogs sloop slope slosh sloth slots ' +
    'slows slugs slums slung slunk slurp slurs slush slyly smack small smart smash smear smell smelt ' +
    'smile smirk smite smith smock smoke smoky smote snacks snafu snags snail snake snaky snaps snare ' +
    'snarl sneak sneer snide sniff snipe snips snobs snoop snoot snore snort snots snout snowy snubs ' +
    'snuck snuffs soapy soaked soaps sobs socks sodas sofas softs soggy soils solar soled soles solid ' +
    'solos solve sonar songs sonic sooth sooty soppy sores sorry sorts souls sound soups soupy sours ' +
    'south sowed sower space spade spank spans spare spark spars spasm spate spawn speak spear speck ' +
    'specs speed spell spelt spend spent sperm spice spicy spied spies spike spiky spill spilt spine ' +
    'spins spiny spire spite spits splat split spoil spoke spoof spook spool spoon spore sport spots ' +
    'spout sprat spray spree sprig spuds spunk spurn spurs spurt squad squat squib squid stabs stack ' +
    'staff stage stags staid stain stair stake stale stalk stall stamp stand stank stars start stash ' +
    'state stats stave stays stead steak steal steam steed steel steep steer stems steps stern stews ' +
    'stick stiff still stilt sting stink stint stirs stock stoic stoke stole stomp stone stony stood ' +
    'stool stoop stops store stork storm story stout stove stows strap straw stray strip stabs strum ' +
    'strut stubs stuck studs study stuff stump stung stunk stuns stunt style suave sucks suds sugar ' +
    'suite suits sulks sulky sully sumac sumps sunny super surer surfs surge surly sushi swabs swami ' +
    'swamp swans swaps swarm swash swath swats swear sweat sweep sweet swell swept swift swigs swill ' +
    'swims swine swing swipe swirl swish swiss swoon swoop sword swore sworn swung synod syrup tabby ' +
    'table taboo tacit tacky tacts taffy tails taint taken taker takes tales talks tally talon tamed ' +
    'tamer tames tangs tango tangy tanks taped taper tapes tapir tardy tares tarot tarps tarry tarts ' +
    'tasks taste tasty tatty taunt tawny taxed taxes taxis teach teams tears teary tease techs teddy ' +
    'teens teeny teeth tells tempo temps tends tenet tenor tense tents tenth tepee tepid terms terra ' +
    'terse tests testy texts thank thaws theft their theme there these theta thick thief thigh thing ' +
    'think third thongs thorn those three threw throb throw thrum thuds thugs thumb thump thyme tiara ' +
    'tibia ticks tidal tides tiers tiger tight tilde tiled tiles tills tilts timed timer times timid ' +
    'tings tints tipsy tired tires titan tithe title toads toast today toddy toils token tolls tombs ' +
    'tomes tonal toned toner tones tonga tongs tonic tools tooth topaz topic torch torso torus total ' +
    'toted totem totes touch tough tours towel tower towns toxic toxin trace track tract trade trail ' +
    'train trait tramp trams traps trash trawl trays tread treat trees trend triad trial tribe trice ' +
    'trick tried tries trike trims trios tripe trips trite troll troop trope trots trout trove truce ' +
    'truck trued truer trues truly trump trunk truss trust truth tryst tubal tubas tuber tubes tucks ' +
    'tufts tulip tulle tumor tuned tuner tunes tunic turbo turns tusks tutor twang tweak tweed tweet ' +
    'twice twigs twine twins twirl twist twits twixt typed types typos udder ulcer ultra umbra uncle ' +
    'uncut under undid undue unfed unfit unify union unite units unity unlit unmet unset untie until ' +
    'unwed unzip upper upset urban urges urine usage users usher using usual usurp utter vague valet ' +
    'valid valor value valve vanes vapid vapor vases vault vaunt veers vegan veils veins veldt venom ' +
    'vents venue verbs verge verse verso verve vests vetos vexed vexes vials vibes vicar vices video ' +
    'views vigil vigor villa vines vinyl viola viper viral virus visas visit visor vista vital vivid ' +
    'vixen vocal vodka vogue voice voids voila volts vomit voted voter votes vouch vowed vowel voxed ' +
    'vying wacky waded wader wades wafer wfts waged wager wages wagon waifs wails waist waits waive ' +
    'waked waken wakes walks walls waltz wands wanes wants wards wares warms warns warps warts warty ' +
    'wasps waste watch water watts waved waver waves waxed waxes waxen weary weave webby wedge weeds ' +
    'weedy weeks weeps weigh weird welch welds wells welsh welts wench wends wetly whack whale wharf ' +
    'wheat wheel whelp where which whiff while whims whine whiny whips whirl whisk white whits whole ' +
    'whoop whose wicks widen wider wides widow width wield wights wilds wiles wills willy wimps wimpy ' +
    'wince winch winds windy wines wings winks wiped wiper wipes wired wires wiry wiser wises wisps ' +
    'wispy witch witty wives woken wolves woman women wombs wonks wonky woods woody wooed wooer woofs ' +
    'wools wooly woozy words wordy works world worms wormy worry worse worst worth would wound woven ' +
    'wowed wrack wraps wrath wreak wreck wrens wrest wring wrist write writs wrong wrote wrung wryly ' +
    'yacht yacks yanks yards yarns yawns yearn years yeast yells yelps yields yodel yokes yolks young ' +
    'yours youth yowls zebra zeros zesty zilch zincs zings zippy zonal zoned zones zooms';

function normalizeWordList(raw) {
    const out = [];
    const seen = new Set();
    for (const token of raw.split(/\s+/)) {
        const w = token.trim().toLowerCase();
        if (!/^[a-z]{5}$/.test(w) || seen.has(w)) continue;
        seen.add(w);
        out.push(w);
    }
    return out;
}

export const WORDLE_ANSWERS = Object.freeze(normalizeWordList(ANSWERS_RAW));

const validSet = new Set(WORDLE_ANSWERS);
for (const word of normalizeWordList(EXTRA_VALID_RAW)) validSet.add(word);
for (const word of normalizeWordList(readFileSync(new URL('./wordle-valid-words.txt', import.meta.url), 'utf8'))) {
    validSet.add(word);
}

export const WORDLE_VALID = validSet;

export function isValidWord(word) {
    return typeof word === 'string' && WORDLE_VALID.has(word.trim().toLowerCase());
}
