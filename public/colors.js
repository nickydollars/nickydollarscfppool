// School colors for the Admin "Set the field" helper.
// Every current FBS school (136) plus Sacramento State (moving up to FBS in 2026).
// color = the school's PRIMARY brand color (hex). verify: true = I'm not sure which color the school treats as
// primary (two-color identity) or of the exact shade; check those by hand. No runtime lookups.
// aliases are matched case-insensitively, ignoring punctuation; "St." = "State", "&" = "and".

export const SCHOOLS = [
  // ACC
  { name: 'Boston College', color: '#8A100B', aliases: ['BC', 'Eagles'] },
  { name: 'California', color: '#003262', aliases: ['Cal', 'Golden Bears', 'UC Berkeley'] },
  { name: 'Clemson', color: '#F56600', aliases: ['Tigers'] },
  { name: 'Duke', color: '#003087', aliases: ['Blue Devils'] },
  { name: 'Florida State', color: '#782F40', aliases: ['FSU', 'Seminoles', 'Noles'] },
  { name: 'Georgia Tech', color: '#B3A369', aliases: ['GT', 'Yellow Jackets'], verify: true },
  { name: 'Louisville', color: '#AD0000', aliases: ['Cardinals'] },
  { name: 'Miami (FL)', color: '#F47321', aliases: ['Miami', 'Miami FL', 'Miami Florida', 'Miami Hurricanes', 'Hurricanes', 'The U'], verify: true },
  { name: 'NC State', color: '#CC0000', aliases: ['North Carolina State', 'Wolfpack'] },
  { name: 'North Carolina', color: '#7BAFD4', aliases: ['UNC', 'Tar Heels', 'Carolina'] },
  { name: 'Pittsburgh', color: '#003594', aliases: ['Pitt', 'Panthers'] },
  { name: 'SMU', color: '#C8102E', aliases: ['Southern Methodist', 'Mustangs'], verify: true },
  { name: 'Stanford', color: '#8C1515', aliases: ['Cardinal'] },
  { name: 'Syracuse', color: '#F76900', aliases: ['Cuse', 'Orange'] },
  { name: 'Virginia', color: '#232D4B', aliases: ['UVA', 'Cavaliers', 'Wahoos'] },
  { name: 'Virginia Tech', color: '#861F41', aliases: ['VT', 'Hokies'] },
  { name: 'Wake Forest', color: '#9E7E38', aliases: ['Wake', 'Demon Deacons'], verify: true },
  // Big Ten
  { name: 'Illinois', color: '#E84A27', aliases: ['Fighting Illini', 'Illini'] },
  { name: 'Indiana', color: '#990000', aliases: ['IU', 'Hoosiers'] },
  { name: 'Iowa', color: '#FFCD00', aliases: ['Hawkeyes'] },
  { name: 'Maryland', color: '#E03A3E', aliases: ['Terrapins', 'Terps'] },
  { name: 'Michigan', color: '#00274C', aliases: ['Wolverines', 'UM'] },
  { name: 'Michigan State', color: '#18453B', aliases: ['MSU', 'Spartans'] },
  { name: 'Minnesota', color: '#7A0019', aliases: ['Gophers', 'Golden Gophers'] },
  { name: 'Nebraska', color: '#E41C38', aliases: ['Cornhuskers', 'Huskers'] },
  { name: 'Northwestern', color: '#4E2A84', aliases: ['Wildcats NU', 'NU'] },
  { name: 'Ohio State', color: '#BB0000', aliases: ['The Ohio State', 'Buckeyes', 'tOSU'] },
  { name: 'Oregon', color: '#154733', aliases: ['Ducks'] },
  { name: 'Penn State', color: '#041E42', aliases: ['PSU', 'Nittany Lions'] },
  { name: 'Purdue', color: '#CFB991', aliases: ['Boilermakers'], verify: true },
  { name: 'Rutgers', color: '#CC0033', aliases: ['Scarlet Knights'] },
  { name: 'UCLA', color: '#2774AE', aliases: ['Bruins'] },
  { name: 'USC', color: '#990000', aliases: ['Southern California', 'Southern Cal', 'Trojans'] },
  { name: 'Washington', color: '#4B2E83', aliases: ['UW', 'Huskies'] },
  { name: 'Wisconsin', color: '#C5050C', aliases: ['Badgers'] },
  // Big 12
  { name: 'Arizona', color: '#AB0520', aliases: ['Wildcats UA', 'UA'], verify: true },
  { name: 'Arizona State', color: '#8C1D40', aliases: ['ASU', 'Sun Devils'] },
  { name: 'Baylor', color: '#154734', aliases: ['Bears BU'] },
  { name: 'BYU', color: '#002E5D', aliases: ['Brigham Young', 'Cougars BYU'] },
  { name: 'Cincinnati', color: '#E00122', aliases: ['Bearcats', 'Cincy'] },
  { name: 'Colorado', color: '#CFB87C', aliases: ['Buffaloes', 'Buffs', 'CU'] },
  { name: 'Houston', color: '#C8102E', aliases: ['Cougars UH', 'UH'] },
  { name: 'Iowa State', color: '#C8102E', aliases: ['ISU', 'Cyclones'] },
  { name: 'Kansas', color: '#0051BA', aliases: ['KU', 'Jayhawks'] },
  { name: 'Kansas State', color: '#512888', aliases: ['K-State', 'KSU', 'Wildcats KSU'] },
  { name: 'Oklahoma State', color: '#FF7300', aliases: ['OK State', 'Cowboys', 'Pokes'] },
  { name: 'TCU', color: '#4D1979', aliases: ['Texas Christian', 'Horned Frogs'] },
  { name: 'Texas Tech', color: '#CC0000', aliases: ['TTU', 'Red Raiders'] },
  { name: 'UCF', color: '#BA9B37', aliases: ['Central Florida', 'Knights'], verify: true },
  { name: 'Utah', color: '#CC0000', aliases: ['Utes'] },
  { name: 'West Virginia', color: '#002855', aliases: ['WVU', 'Mountaineers'] },
  // SEC
  { name: 'Alabama', color: '#9E1B32', aliases: ['Bama', 'Crimson Tide'] },
  { name: 'Arkansas', color: '#9D2235', aliases: ['Razorbacks', 'Hogs'] },
  { name: 'Auburn', color: '#0C2340', aliases: ['Tigers AU'] },
  { name: 'Florida', color: '#0021A5', aliases: ['UF', 'Gators'] },
  { name: 'Georgia', color: '#BA0C2F', aliases: ['UGA', 'Bulldogs UGA'] },
  { name: 'Kentucky', color: '#0033A0', aliases: ['UK', 'Wildcats UK'] },
  { name: 'LSU', color: '#461D7C', aliases: ['Louisiana State', 'Tigers LSU'] },
  { name: 'Mississippi State', color: '#660000', aliases: ['Miss State', 'MSST', 'Bulldogs MSU'] },
  { name: 'Missouri', color: '#F1B82D', aliases: ['Mizzou', 'Tigers MU'] },
  { name: 'Oklahoma', color: '#841617', aliases: ['OU', 'Sooners'] },
  { name: 'Ole Miss', color: '#CE1126', aliases: ['Mississippi', 'Rebels'] },
  { name: 'South Carolina', color: '#73000A', aliases: ['Gamecocks', 'USC Gamecocks'] },
  { name: 'Tennessee', color: '#FF8200', aliases: ['Vols', 'Volunteers'] },
  { name: 'Texas', color: '#BF5700', aliases: ['Longhorns', 'UT'] },
  { name: 'Texas A&M', color: '#500000', aliases: ['TAMU', 'Aggies', 'A&M'] },
  { name: 'Vanderbilt', color: '#866D4B', aliases: ['Vandy', 'Commodores'], verify: true },
  // Pac-12
  { name: 'Oregon State', color: '#DC4405', aliases: ['Beavers'] },
  { name: 'Washington State', color: '#981E32', aliases: ['Wazzu', 'WSU', 'Cougars WSU'] },
  // Independents
  { name: 'Notre Dame', color: '#0C2340', aliases: ['ND', 'Fighting Irish', 'Irish'] },
  { name: 'UConn', color: '#000E2F', aliases: ['Connecticut', 'Huskies UConn'] },
  // American
  { name: 'Army', color: '#000000', aliases: ['Army West Point', 'Black Knights'], verify: true },
  { name: 'Charlotte', color: '#046A38', aliases: ['49ers'] },
  { name: 'East Carolina', color: '#592A8A', aliases: ['ECU', 'Pirates'] },
  { name: 'Florida Atlantic', color: '#003366', aliases: ['FAU', 'Owls FAU'] },
  { name: 'Memphis', color: '#003087', aliases: ['Tigers Memphis'] },
  { name: 'Navy', color: '#00205B', aliases: ['Midshipmen'] },
  { name: 'North Texas', color: '#00853E', aliases: ['UNT', 'Mean Green'] },
  { name: 'Rice', color: '#00205B', aliases: ['Owls Rice'] },
  { name: 'South Florida', color: '#006747', aliases: ['USF', 'Bulls'] },
  { name: 'Temple', color: '#9D2235', aliases: ['Owls Temple'] },
  { name: 'Tulane', color: '#006747', aliases: ['Green Wave'] },
  { name: 'Tulsa', color: '#002D72', aliases: ['Golden Hurricane'] },
  { name: 'UAB', color: '#1E6B52', aliases: ['Alabama Birmingham', 'Blazers'] },
  { name: 'UTSA', color: '#0C2340', aliases: ['Texas San Antonio', 'Roadrunners'], verify: true },
  // Conference USA
  { name: 'Delaware', color: '#00539F', aliases: ['Blue Hens'] },
  { name: 'FIU', color: '#081E3F', aliases: ['Florida International', 'Panthers FIU'] },
  { name: 'Jacksonville State', color: '#CC0000', aliases: ['Jax State', 'Gamecocks JSU'] },
  { name: 'Kennesaw State', color: '#FDBB30', aliases: ['KSU Owls', 'Owls KSU'], verify: true },
  { name: 'Liberty', color: '#002D62', aliases: ['Flames'] },
  { name: 'Louisiana Tech', color: '#002F8B', aliases: ['La Tech', 'Bulldogs Tech'] },
  { name: 'Middle Tennessee', color: '#0066CC', aliases: ['MTSU', 'Blue Raiders'] },
  { name: 'Missouri State', color: '#5E0009', aliases: ['Bears MoState', 'Mo State'] },
  { name: 'New Mexico State', color: '#861F41', aliases: ['NMSU', 'Aggies NMSU'] },
  { name: 'Sam Houston', color: '#F47321', aliases: ['Sam Houston State', 'Bearkats'], verify: true },
  { name: 'UTEP', color: '#FF8200', aliases: ['Texas El Paso', 'Miners'], verify: true },
  { name: 'Western Kentucky', color: '#C60C30', aliases: ['WKU', 'Hilltoppers'] },
  // MAC
  { name: 'Akron', color: '#041E42', aliases: ['Zips'], verify: true },
  { name: 'Ball State', color: '#BA0C2F', aliases: ['Cardinals Ball State'] },
  { name: 'Bowling Green', color: '#FE5000', aliases: ['BGSU', 'Falcons BG'] },
  { name: 'Buffalo', color: '#005BBB', aliases: ['UB', 'Bulls Buffalo'] },
  { name: 'Central Michigan', color: '#6A0032', aliases: ['CMU', 'Chippewas'] },
  { name: 'Eastern Michigan', color: '#006633', aliases: ['EMU', 'Eagles EMU'] },
  { name: 'Kent State', color: '#002664', aliases: ['Golden Flashes'], verify: true },
  { name: 'Miami (OH)', color: '#C3142D', aliases: ['Miami OH', 'Miami Ohio', 'Miami of Ohio', 'RedHawks'] },
  { name: 'Northern Illinois', color: '#BA0C2F', aliases: ['NIU', 'Huskies NIU'] },
  { name: 'Ohio', color: '#00694E', aliases: ['Ohio Bobcats', 'Bobcats'] },
  { name: 'Toledo', color: '#15397F', aliases: ['Rockets'] },
  { name: 'UMass', color: '#881C1C', aliases: ['Massachusetts', 'Minutemen'] },
  { name: 'Western Michigan', color: '#6C4023', aliases: ['WMU', 'Broncos WMU'], verify: true },
  // Mountain West
  { name: 'Air Force', color: '#003087', aliases: ['Falcons', 'USAFA'] },
  { name: 'Boise State', color: '#0033A0', aliases: ['Broncos', 'BSU'] },
  { name: 'Colorado State', color: '#1E4D2B', aliases: ['CSU', 'Rams'] },
  { name: 'Fresno State', color: '#DB0032', aliases: ['Bulldogs Fresno'] },
  { name: "Hawai'i", color: '#024731', aliases: ['Hawaii', 'Rainbow Warriors'] },
  { name: 'Nevada', color: '#003366', aliases: ['Wolf Pack'] },
  { name: 'New Mexico', color: '#BA0C2F', aliases: ['UNM', 'Lobos'] },
  { name: 'San Diego State', color: '#A6192E', aliases: ['SDSU', 'Aztecs'] },
  { name: 'San Jose State', color: '#0055A2', aliases: ['SJSU', 'Spartans SJSU'] },
  { name: 'UNLV', color: '#CF0A2C', aliases: ['Rebels UNLV'] },
  { name: 'Utah State', color: '#0F2439', aliases: ['USU', 'Aggies USU'] },
  { name: 'Wyoming', color: '#492F24', aliases: ['Cowboys Wyoming'], verify: true },
  // Sun Belt
  { name: 'Appalachian State', color: '#222222', aliases: ['App State', 'Mountaineers App'], verify: true },
  { name: 'Arkansas State', color: '#CC092F', aliases: ['A-State', 'Red Wolves'] },
  { name: 'Coastal Carolina', color: '#006F71', aliases: ['Coastal', 'Chanticleers'] },
  { name: 'Georgia Southern', color: '#011E41', aliases: ['Eagles GSU'] },
  { name: 'Georgia State', color: '#0039A6', aliases: ['Panthers GSU'] },
  { name: 'James Madison', color: '#450084', aliases: ['JMU', 'Dukes'] },
  { name: 'Louisiana', color: '#CE181E', aliases: ['Louisiana Lafayette', 'UL Lafayette', 'Ragin Cajuns'] },
  { name: 'ULM', color: '#840029', aliases: ['Louisiana Monroe', 'UL Monroe', 'Warhawks'] },
  { name: 'Marshall', color: '#00B140', aliases: ['Thundering Herd'] },
  { name: 'Old Dominion', color: '#003057', aliases: ['ODU', 'Monarchs'] },
  { name: 'South Alabama', color: '#00205B', aliases: ['Jaguars'] },
  { name: 'Southern Miss', color: '#FFAB00', aliases: ['Southern Mississippi', 'Golden Eagles'], verify: true },
  { name: 'Texas State', color: '#501214', aliases: ['Bobcats Texas State', 'TXST'] },
  { name: 'Troy', color: '#8A2432', aliases: ['Trojans Troy'] },
  // Joining FBS in 2026 (MAC, football only)
  { name: 'Sacramento State', color: '#043927', aliases: ['Sac State', 'Hornets'], verify: true },
];

// "Ohio St." -> "ohio state", "Texas A&M" -> "texas and m", drops punctuation and "university"/"the".
export function normalizeTeam(s) {
  return String(s || '').toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\bst\b/g, 'state')
    .replace(/\b(the|university|univ|of)\b/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

const INDEX = new Map();
for (const sch of SCHOOLS) {
  for (const key of [sch.name, ...sch.aliases]) {
    const k = normalizeTeam(key);
    if (k && !INDEX.has(k)) INDEX.set(k, sch);
  }
}

export function findSchool(text) {
  return INDEX.get(normalizeTeam(text)) || null;
}

// Black or white text, whichever contrasts more with the given background (WCAG relative luminance).
export function contrastText(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return '#111111';
  const ch = [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16) / 255).map(c => c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const L = 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  return (1.05 / (L + 0.05)) >= ((L + 0.05) / 0.05) ? '#FFFFFF' : '#111111';
}
