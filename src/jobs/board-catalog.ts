/** Public ATS kind. `custom` means we know the careers host and the resolver can still upgrade it. */
export type AtsKind =
  | "greenhouse"
  | "lever"
  | "ashby"
  | "smartrecruiters"
  | "workday"
  | "avature"
  | "icims"
  | "eightfold"
  | "oracle"
  | "taleo"
  | "successfactors"
  | "phenom"
  | "custom";

export interface BoardRow {
  name: string;
  kind: AtsKind;
  /** Board slug, Workday tenant, or Oracle host label. */
  slug: string;
  host: string;
  /** Workday site, Oracle site number, or empty. */
  site: string;
  /** Direct JSON endpoint when the board is not a standard slug API. */
  endpoint: string;
}

/**
 * Curated employers. JSON boards are listed first so role-only fan-out tries the public APIs
 * we can actually query. Everyone else is a careers host until search finds the ATS.
 * Slugs are public board ids, not secrets.
 */
const LINES = `
Stripe|greenhouse|stripe|stripe.com
Airbnb|greenhouse|airbnb|airbnb.com
Coinbase|greenhouse|coinbase|coinbase.com
Discord|greenhouse|discord|discord.com
Figma|greenhouse|figma|figma.com
GitLab|greenhouse|gitlab|gitlab.com
Dropbox|greenhouse|dropbox|dropbox.com
Robinhood|greenhouse|robinhood|robinhood.com
Plaid|greenhouse|plaid|plaid.com
Brex|greenhouse|brex|brex.com
Gusto|greenhouse|gusto|gusto.com
Affirm|greenhouse|affirm|affirm.com
Chime|greenhouse|chime|chime.com
Instacart|greenhouse|instacart|instacart.com
DoorDash|greenhouse|doordash|doordash.com
Lyft|greenhouse|lyft|lyft.com
Pinterest|greenhouse|pinterest|pinterest.com
Reddit|greenhouse|reddit|reddit.com
Datadog|greenhouse|datadog|datadog.com
Cloudflare|greenhouse|cloudflare|cloudflare.com
HashiCorp|greenhouse|hashicorp|hashicorp.com
MongoDB|greenhouse|mongodb|mongodb.com
Elastic|greenhouse|elastic|elastic.co
Okta|greenhouse|okta|okta.com
Twilio|greenhouse|twilio|twilio.com
HubSpot|greenhouse|hubspot|hubspot.com
Asana|greenhouse|asana|asana.com
Airtable|greenhouse|airtable|airtable.com
Webflow|greenhouse|webflow|webflow.com
Supabase|greenhouse|supabase|supabase.com
Retool|greenhouse|retool|retool.com
Rippling|greenhouse|rippling|rippling.com
Deel|greenhouse|deel|deel.com
Andela|greenhouse|andela|andela.com
Intercom|greenhouse|intercom|intercom.com
Duolingo|greenhouse|duolingo|duolingo.com
Coursera|greenhouse|coursera|coursera.com
Etsy|greenhouse|etsy|etsy.com
Wayfair|greenhouse|wayfair|wayfair.com
SoFi|greenhouse|sofi|sofi.com
Toast|greenhouse|toast|toasttab.com
Klaviyo|greenhouse|klaviyo|klaviyo.com
Amplitude|greenhouse|amplitude|amplitude.com
Zapier|greenhouse|zapier|zapier.com
Calendly|greenhouse|calendly|calendly.com
Flexport|greenhouse|flexport|flexport.com
Checkr|greenhouse|checkr|checkr.com
Algolia|greenhouse|algolia|algolia.com
Confluent|greenhouse|confluent|confluent.io
DigitalOcean|greenhouse|digitalocean|digitalocean.com
Fastly|greenhouse|fastly|fastly.com
PagerDuty|greenhouse|pagerduty|pagerduty.com
Uber|greenhouse|uber|uber.com
Anthropic|greenhouse|anthropic|anthropic.com
Grafana|greenhouse|grafana|grafana.com
Benchling|greenhouse|benchling|benchling.com
Contentful|greenhouse|contentful|contentful.com
Lattice|greenhouse|lattice|lattice.com
Mixpanel|greenhouse|mixpanel|mixpanel.com
Block|greenhouse|block|block.xyz
Sentry|greenhouse|sentry|sentry.io
Postman|greenhouse|postman|postman.com
Flutterwave|custom|flutterwavego|flutterwave.com|https://flutterwavego.bamboohr.com/careers/list
Spotify|lever|spotify|spotify.com
Netflix|lever|netflix|netflix.com
Shopify|lever|shopify|shopify.com
Palantir|lever|palantir|palantir.com
Kraken|lever|kraken|kraken.com
OpenAI|ashby|openai|openai.com
Linear|ashby|linear|linear.app
Notion|ashby|notion|notion.com
Vercel|ashby|vercel|vercel.com
Ramp|ashby|ramp|ramp.com
Visa|smartrecruiters|Visa|visa.com
Bosch|smartrecruiters|Bosch|bosch.com
Shell|workday|shell|shell.wd3.myworkdayjobs.com|ShellCareers
NVIDIA|workday|nvidia|nvidia.wd5.myworkdayjobs.com|NVIDIAExternalCareerSite
Unilever|workday|unilever|unilever.wd3.myworkdayjobs.com|Unilever_Experienced_Professionals
JPMorgan|oracle|jpmc|jpmc.fa.oraclecloud.com|CX_1001
Bloomberg|avature|bloomberg|bloomberg.avature.net
Google|custom|google|careers.google.com|https://www.google.com/about/careers/applications/jobs/results/
Meta|custom|meta|metacareers.com|https://www.metacareers.com/jobsearch/
Goldman Sachs|custom|goldmansachs|higher.gs.com
Deloitte|avature|deloitte|apply.deloitte.com
Amazon|custom|amazon|amazon.jobs
Microsoft|custom|microsoft|careers.microsoft.com
Apple|custom|apple|jobs.apple.com
Tesla|custom|tesla|tesla.com
Intel|custom|intel|jobs.intel.com
Samsung|custom|samsung|careers.samsung.com
IBM|custom|ibm|careers.ibm.com
Oracle|custom|oracle|careers.oracle.com
Salesforce|custom|salesforce|careers.salesforce.com
Adobe|custom|adobe|careers.adobe.com
Cisco|custom|cisco|jobs.cisco.com
Qualcomm|custom|qualcomm|careers.qualcomm.com
AMD|custom|amd|careers.amd.com
Arm|custom|arm|careers.arm.com
Broadcom|custom|broadcom|broadcom.com
TSMC|custom|tsmc|careers.tsmc.com
ASML|custom|asml|asml.com
SAP|custom|sap|jobs.sap.com
ServiceNow|custom|servicenow|careers.servicenow.com
Workday|custom|workday|workday.wd5.myworkdayjobs.com
Intuit|custom|intuit|jobs.intuit.com
PayPal|custom|paypal|careers.paypal.com
Square|custom|square|block.xyz
Atlassian|custom|atlassian|atlassian.com
Slack|custom|slack|slack.com
Zoom|custom|zoom|careers.zoom.us
Snowflake|custom|snowflake|careers.snowflake.com
Databricks|custom|databricks|databricks.com
Palantir Technologies|custom|palantir|palantir.com
ByteDance|custom|bytedance|jobs.bytedance.com
TikTok|custom|tiktok|careers.tiktok.com
Snap|custom|snap|careers.snap.com
Twitter|custom|twitter|careers.x.com
X|custom|x|careers.x.com
LinkedIn|custom|linkedin|careers.linkedin.com
eBay|custom|ebay|careers.ebay.com
Booking|custom|booking|careers.booking.com
Expedia|custom|expedia|lifeatexpedia.com
Airbnb Careers|custom|airbnb|careers.airbnb.com
Uber Careers|custom|uber|uber.com
Grab|custom|grab|grab.careers
Gojek|custom|gojek|careers.gojek.com
Sea|custom|sea|career.sea.com
Shopee|custom|shopee|careers.shopee.com
Mercado Libre|custom|mercadolibre|careers-meli.mercadolibre.com
Nubank|custom|nubank|nubank.com.br
Revolut|custom|revolut|revolut.com
Monzo|custom|monzo|monzo.com
Wise|custom|wise|wise.jobs
Klarna|custom|klarna|klarna.com
Adyen|custom|adyen|careers.adyen.com
Checkout|custom|checkout|checkout.com
Paystack|custom|paystack|paystack.com
Kuda|custom|kuda|kuda.com
Interswitch|custom|interswitch|interswitchgroup.com
PiggyVest|custom|piggyvest|piggyvest.com
Cowrywise|custom|cowrywise|cowrywise.com
Jumia|custom|jumia|group.jumia.com
Moniepoint|custom|moniepoint|moniepoint.com
OPay|custom|opay|opayweb.com
Chipper Cash|custom|chipper|chippercash.com
Wave|custom|wave|wave.com
M-Pesa|custom|mpesa|safaricom.co.ke
Safaricom|custom|safaricom|safaricom.co.ke
MTN|custom|mtn|mtn.com
Airtel|custom|airtel|airtel.com
Dangote|custom|dangote|dangote.com
GTBank|custom|gtbank|gtbank.com
Access Bank|custom|accessbank|accessbankplc.com
Zenith Bank|custom|zenith|zenithbank.com
Standard Bank|custom|standardbank|standardbank.com
FirstBank|custom|firstbank|firstbanknigeria.com
UBA|custom|uba|ubagroup.com
Ecobank|custom|ecobank|ecobank.com
Absa|custom|absa|absa.africa
Nedbank|custom|nedbank|nedbank.co.za
Capitec|custom|capitec|capitecbank.co.za
Discovery|custom|discovery|discovery.co.za
Naspers|custom|naspers|naspers.com
Prosus|custom|prosus|prosus.com
Shoprite|custom|shoprite|shopriteholdings.co.za
McKinsey|custom|mckinsey|mckinsey.com
BCG|custom|bcg|careers.bcg.com
Bain|custom|bain|bain.com
Accenture|custom|accenture|accenture.com
KPMG|custom|kpmg|kpmg.com
PwC|custom|pwc|pwc.com
EY|custom|ey|ey.com
Deloitte UK|custom|deloitte|jobs.deloitte.com
Oliver Wyman|custom|oliverwyman|oliverwyman.com
Roland Berger|custom|rolandberger|rolandberger.com
Capgemini|custom|capgemini|capgemini.com
Cognizant|custom|cognizant|careers.cognizant.com
Infosys|custom|infosys|infosys.com
TCS|custom|tcs|tcs.com
Wipro|custom|wipro|careers.wipro.com
HCL|custom|hcl|hcltech.com
Tech Mahindra|custom|techmahindra|careers.techmahindra.com
Morgan Stanley|custom|morganstanley|morganstanley.com
Bank of America|custom|bankofamerica|careers.bankofamerica.com
Citi|custom|citi|jobs.citi.com
Barclays|custom|barclays|search.jobs.barclays
HSBC|custom|hsbc|hsbc.com
BlackRock|custom|blackrock|careers.blackrock.com
Blackstone|custom|blackstone|blackstone.com
KKR|custom|kkr|kkr.com
Carlyle|custom|carlyle|carlyle.com
Apollo|custom|apollo|apollo.com
Citadel|custom|citadel|citadel.com
Two Sigma|custom|twosigma|careers.twosigma.com
Jane Street|custom|janestreet|janestreet.com
DE Shaw|custom|deshaw|deshaw.com
Point72|custom|point72|careers.point72.com
Bridgewater|custom|bridgewater|careers.bridgewater.com
Millennium|custom|millennium|mlp.com
Jump Trading|custom|jumptrading|jumptrading.com
DRW|custom|drw|drw.com
Optiver|custom|optiver|optiver.com
IMC|custom|imc|imc.com
Flow Traders|custom|flowtraders|flowtraders.com
Virtu|custom|virtu|virtu.com
Goldman|custom|goldman|goldmansachs.com
Deutsche Bank|custom|deutschebank|careers.db.com
UBS|custom|ubs|ubs.com
Credit Suisse|custom|creditsuisse|credit-suisse.com
BNP Paribas|custom|bnpparibas|group.bnpparibas
Societe Generale|custom|societegenerale|careers.societegenerale.com
Credit Agricole|custom|creditagricole|credit-agricole.com
ING|custom|ing|ing.jobs
Rabobank|custom|rabobank|rabobank.com
Nordea|custom|nordea|nordea.com
Danske Bank|custom|danskebank|danskebank.com
SEB|custom|seb|sebgroup.com
Handelsbanken|custom|handelsbanken|handelsbanken.com
Standard Chartered|custom|standardchartered|sc.com
DBS|custom|dbs|dbs.com
OCBC|custom|ocbc|ocbc.com
UOB|custom|uob|uobgroup.com
Maybank|custom|maybank|maybank.com
CIMB|custom|cimb|cimb.com
ICBC|custom|icbc|icbc.com.cn
Bank of China|custom|bankofchina|boc.cn
China Construction Bank|custom|ccb|ccb.com
Agricultural Bank of China|custom|abchina|abchina.com
Mitsubishi UFJ|custom|mufg|mufg.jp
Mizuho|custom|mizuho|mizuhogroup.com
SMBC|custom|smbc|smbc.co.jp
Nomura|custom|nomura|nomura.com
SoftBank|custom|softbank|softbank.jp
Sony|custom|sony|sony.com
Toyota|custom|toyota|toyota.com
Honda|custom|honda|honda.com
Nissan|custom|nissan|nissanmotor.jobs
Hyundai|custom|hyundai|hyundai.com
Samsung Electronics|custom|samsung|samsung.com
LG|custom|lg|lg.com
SK Hynix|custom|skhynix|skhynix.com
Tencent|custom|tencent|careers.tencent.com
Alibaba|custom|alibaba|careers.alibaba.com
Baidu|custom|baidu|talent.baidu.com
JD|custom|jd|jd.com
Meituan|custom|meituan|zhaopin.meituan.com
Pinduoduo|custom|pinduoduo|pinduoduo.com
NetEase|custom|netease|netease.com
Xiaomi|custom|xiaomi|hr.xiaomi.com
Huawei|custom|huawei|career.huawei.com
Lenovo|custom|lenovo|jobs.lenovo.com
DJI|custom|dji|we.dji.com
BYD|custom|byd|byd.com
CATL|custom|catl|catl.com
Siemens|custom|siemens|jobs.siemens.com
Bosch Careers|custom|bosch|bosch.com
BMW|custom|bmw|bmw.jobs
Mercedes-Benz|custom|mercedes|mercedes-benz.com
Volkswagen|custom|volkswagen|volkswagen-karriere.de
Porsche|custom|porsche|porsche.com
Airbus|custom|airbus|airbus.com
Rolls-Royce|custom|rollsroyce|careers.rolls-royce.com
BAE Systems|custom|baesystems|baesystems.com
Lockheed Martin|custom|lockheed|lockheedmartinjobs.com
Boeing|custom|boeing|boeing.com
Northrop Grumman|custom|northrop|northropgrumman.com
Raytheon|custom|raytheon|rtx.com
General Electric|custom|ge|ge.com
Honeywell|custom|honeywell|careers.honeywell.com
3M|custom|3m|3m.com
Schneider Electric|custom|schneider|se.com
ABB|custom|abb|careers.abb
Hitachi|custom|hitachi|hitachi.com
Panasonic|custom|panasonic|careers.panasonic.com
Philips|custom|philips|philips.com
Ericsson|custom|ericsson|ericsson.com
Nokia|custom|nokia|nokia.com
Vodafone|custom|vodafone|jobs.vodafone.com
BT|custom|bt|bt.com
Orange|custom|orange|orange.jobs
Deutsche Telekom|custom|telekom|telekom.com
Telefonica|custom|telefonica|telefonica.com
Reliance|custom|reliance|ril.com
Tata|custom|tata|tata.com
Adani|custom|adani|adani.com
Infosys Careers|custom|infosys|careers.infosys.com
Wipro Careers|custom|wipro|wipro.com
Flipkart|custom|flipkart|flipkartcareers.com
Paytm|custom|paytm|paytm.com
PhonePe|custom|phonepe|phonepe.com
Razorpay|custom|razorpay|razorpay.com
Zerodha|custom|zerodha|zerodha.com
Swiggy|custom|swiggy|careers.swiggy.com
Zomato|custom|zomato|zomato.com
Ola|custom|ola|olacabs.com
Freshworks|custom|freshworks|freshworks.com
Zoho|custom|zoho|zohocorp.com
BP|custom|bp|bp.com
TotalEnergies|custom|totalenergies|jobs.totalenergies.com
ExxonMobil|custom|exxonmobil|jobs.exxonmobil.com
Chevron|custom|chevron|careers.chevron.com
Equinor|custom|equinor|equinor.com
Saudi Aramco|custom|aramco|aramco.com
ADNOC|custom|adnoc|adnoc.ae
QatarEnergy|custom|qatarenergy|qatarenergy.qa
Schlumberger|custom|slb|careers.slb.com
Halliburton|custom|halliburton|jobs.halliburton.com
Baker Hughes|custom|bakerhughes|bakerhughes.com
Rio Tinto|custom|riotinto|riotinto.com
BHP|custom|bhp|bhp.com
Glencore|custom|glencore|glencore.com
Anglo American|custom|angloamerican|angloamerican.com
Vale|custom|vale|vale.com
Nestle|custom|nestle|nestle.com
Unilever Careers|custom|unilever|unilever.com
P&G|custom|pg|pgcareers.com
PepsiCo|custom|pepsico|pepsicojobs.com
Coca-Cola|custom|cocacola|coca-colacompany.com
Heineken|custom|heineken|heineken.com
Diageo|custom|diageo|diageo.com
LOreal|custom|loreal|careers.loreal.com
Estee Lauder|custom|esteelauder|elcompanies.com
Nike|custom|nike|careers.nike.com
Adidas|custom|adidas|careers.adidas-group.com
LVMH|custom|lvmh|lvmh.com
Inditex|custom|inditex|inditexcareers.com
H&M|custom|hm|hm.com
IKEA|custom|ikea|ikea.com
Walmart|custom|walmart|careers.walmart.com
Target|custom|target|corporate.target.com
Costco|custom|costco|costco.com
Amazon Retail|custom|amazon|amazon.jobs
Aldi|custom|aldi|aldi.com
Tesco|custom|tesco|tesco-careers.com
Carrefour|custom|carrefour|carrefour.com
Ahold|custom|ahold|aholddelhaize.com
CVS|custom|cvs|jobs.cvshealth.com
Walgreens|custom|walgreens|jobs.walgreens.com
UnitedHealth|custom|unitedhealth|careers.unitedhealthgroup.com
Johnson and Johnson|custom|jnj|careers.jnj.com
Pfizer|custom|pfizer|pfizer.com
Novartis|custom|novartis|novartis.com
Roche|custom|roche|roche.com
AstraZeneca|custom|astrazeneca|careers.astrazeneca.com
GSK|custom|gsk|gsk.com
Sanofi|custom|sanofi|sanofi.com
Merck|custom|merck|merck.com
Eli Lilly|custom|lilly|careers.lilly.com
AbbVie|custom|abbvie|careers.abbvie.com
Amgen|custom|amgen|amgen.com
Gilead|custom|gilead|gilead.com
Moderna|custom|moderna|modernatx.com
BioNTech|custom|biontech|biontech.com
Thermo Fisher|custom|thermofisher|thermofisher.com
Danaher|custom|danaher|danaher.com
Medtronic|custom|medtronic|medtronic.com
Siemens Healthineers|custom|healthineers|siemens-healthineers.com
Illumina|custom|illumina|illumina.com
Reckitt|custom|reckitt|reckitt.com
Colgate|custom|colgate|colgatepalmolive.com
Kimberly-Clark|custom|kimberlyclark|kimberly-clark.com
General Mills|custom|generalmills|generalmills.com
Kraft Heinz|custom|kraftheinz|kraftheinz.com
Mondelez|custom|mondelez|mondelezinternational.com
Mars|custom|mars|careers.mars.com
McDonalds|custom|mcdonalds|careers.mcdonalds.com
Starbucks|custom|starbucks|starbucks.com
Yum|custom|yum|yum.com
Marriott|custom|marriott|careers.marriott.com
Hilton|custom|hilton|jobs.hilton.com
Accor|custom|accor|careers.accor.com
Disney|custom|disney|jobs.disneycareers.com
Warner Bros|custom|warnerbros|warnerbros.com
Comcast|custom|comcast|comcast.com
Netflix Careers|custom|netflix|jobs.netflix.com
Spotify Careers|custom|spotify|lifeatspotify.com
Universal Music|custom|umg|universalmusic.com
Sony Music|custom|sonymusic|sonymusic.com
Electronic Arts|custom|ea|ea.com
Activision|custom|activision|activision.com
Roblox|custom|roblox|careers.roblox.com
Epic Games|custom|epicgames|epicgames.com
Unity|custom|unity|unity.com
Take-Two|custom|taketwo|take2games.com
Ford|custom|ford|corporate.ford.com
General Motors|custom|gm|search-careers.gm.com
Stellantis|custom|stellantis|stellantis.com
Rivian|custom|rivian|rivian.com
Lucid|custom|lucid|lucidmotors.com
SpaceX|custom|spacex|spacex.com
Blue Origin|custom|blueorigin|blueorigin.com
Boeing Careers|custom|boeing|jobs.boeing.com
Air France|custom|airfrance|airfranceklm.com
Lufthansa|custom|lufthansa|lufthansagroup.careers
British Airways|custom|britishairways|careers.ba.com
Emirates|custom|emirates|emiratesgroupcareers.com
Qatar Airways|custom|qatarairways|qatarairways.com
Delta|custom|delta|delta.com
United Airlines|custom|united|careers.united.com
American Airlines|custom|americanairlines|jobs.aa.com
Maersk|custom|maersk|maersk.com
DHL|custom|dhl|careers.dhl.com
FedEx|custom|fedex|careers.fedex.com
UPS|custom|ups|ups.com
Caterpillar|custom|caterpillar|caterpillar.com
John Deere|custom|deere|deere.com
CNH|custom|cnh|cnh.com
Schneider|custom|schneider|se.com
Enel|custom|enel|enel.com
Iberdrola|custom|iberdrola|iberdrola.com
NextEra|custom|nextera|nexteraenergy.com
Orsted|custom|orsted|orsted.com
Iberdrola Energy|custom|iberdrola|iberdrola.com
National Grid|custom|nationalgrid|nationalgrid.com
EDF|custom|edf|edf.fr
Engie|custom|engie|engie.com
RWE|custom|rwe|rwe.com
Vattenfall|custom|vattenfall|vattenfall.com
Statkraft|custom|statkraft|statkraft.com
AIG|custom|aig|aig.com
Allianz|custom|allianz|careers.allianz.com
AXA|custom|axa|axa.com
Zurich|custom|zurich|zurich.com
Chubb|custom|chubb|chubb.com
Prudential|custom|prudential|prudential.com
MetLife|custom|metlife|metlife.com
Manulife|custom|manulife|manulife.com
Sun Life|custom|sunlife|sunlife.com
AIA|custom|aia|aia.com
Ping An|custom|pingan|pingan.com
Berkshire Hathaway|custom|berkshire|berkshirehathaway.com
State Farm|custom|statefarm|statefarm.com
Progressive|custom|progressive|progressive.com
Geico|custom|geico|geico.com
Lloyds|custom|lloyds|lloydsbankinggroup.com
NatWest|custom|natwest|jobs.natwestgroup.com
Santander|custom|santander|santander.com
BBVA|custom|bbva|bbva.com
CaixaBank|custom|caixabank|caixabank.com
Intesa Sanpaolo|custom|intesa|intesasanpaolo.com
UniCredit|custom|unicredit|unicreditgroup.eu
Commerzbank|custom|commerzbank|commerzbank.com
ING Group|custom|ing|ing.com
ABN AMRO|custom|abnamro|abnamro.com
KBC|custom|kbc|kbc.com
Erste|custom|erste|erstegroup.com
Raiffeisen|custom|raiffeisen|rbinternational.com
Sberbank|custom|sberbank|sberbank.com
VTB|custom|vtb|vtb.com
Gazprom|custom|gazprom|gazprom.com
Rosneft|custom|rosneft|rosneft.com
Lukoil|custom|lukoil|lukoil.com
Norilsk|custom|nornickel|nornickel.com
Vale Careers|custom|vale|vale.com
Petrobras|custom|petrobras|petrobras.com.br
Itaú|custom|itau|itau.com.br
Bradesco|custom|bradesco|bradesco.com.br
Ambev|custom|ambev|ambev.com.br
Magazine Luiza|custom|magazineluiza|magazineluiza.com.br
Rappi|custom|rappi|rappi.com
dLocal|custom|dlocal|dlocal.com
Globant|custom|globant|globant.com
MercadoLibre Jobs|custom|mercadolibre|mercadolibre.com
Kavak|custom|kavak|kavak.com
Clip|custom|clip|clip.mx
Bitso|custom|bitso|bitso.com
Canva|custom|canva|canva.com
Atlassian Jobs|custom|atlassian|www.atlassian.com
Afterpay|custom|afterpay|afterpay.com
Xero|custom|xero|xero.com
SEEK|custom|seek|seek.com.au
REA Group|custom|rea|rea-group.com
Commonwealth Bank|custom|commbank|commbank.com.au
ANZ|custom|anz|anz.com
Westpac|custom|westpac|westpac.com.au
NAB|custom|nab|nab.com.au
Macquarie|custom|macquarie|macquarie.com
Qantas|custom|qantas|qantas.com
Woolworths|custom|woolworths|woolworthsgroup.com.au
Coles|custom|coles|coles.com.au
Bunnings|custom|bunnings|bunnings.com.au
Telstra|custom|telstra|telstra.com.au
Optus|custom|optus|optus.com.au
Atlassian Sydney|custom|atlassian|atlassian.com
Canva Jobs|custom|canva|canva.com
SafetyCulture|custom|safetyculture|safetyculture.com
Employment Hero|custom|employmenthero|employmenthero.com
Airwallex|custom|airwallex|airwallex.com
GitHub|custom|github|github.com
Mozilla|custom|mozilla|careers.mozilla.org
Reddit Careers|custom|reddit|redditinc.com
Pinterest Careers|custom|pinterest|pinterest.com
Snapchat|custom|snap|snap.com
Dropbox Careers|custom|dropbox|dropbox.jobs
Box|custom|box|box.com
DocuSign|custom|docusign|docusign.com
Coupa|custom|coupa|coupa.com
Anaplan|custom|anaplan|anaplan.com
Workiva|custom|workiva|workiva.com
Procore|custom|procore|procore.com
Autodesk|custom|autodesk|autodesk.com
Synopsys|custom|synopsys|synopsys.com
Cadence|custom|cadence|cadence.com
Keysight|custom|keysight|keysight.com
Texas Instruments|custom|ti|careers.ti.com
Micron|custom|micron|micron.com
Applied Materials|custom|appliedmaterials|appliedmaterials.com
Lam Research|custom|lamresearch|lamresearch.com
KLA|custom|kla|kla.com
Analog Devices|custom|analog|analog.com
NXP|custom|nxp|nxp.com
Infineon|custom|infineon|infineon.com
STMicroelectronics|custom|st|st.com
Marvell|custom|marvell|marvell.com
Western Digital|custom|westerndigital|westerndigital.com
Seagate|custom|seagate|seagate.com
Dell|custom|dell|jobs.dell.com
HP|custom|hp|jobs.hp.com
HPE|custom|hpe|careers.hpe.com
Lenovo Jobs|custom|lenovo|lenovo.com
Acer|custom|acer|acer.com
Asus|custom|asus|asus.com
Logitech|custom|logitech|logitech.com
Epson|custom|epson|epson.com
Canon|custom|canon|canon.com
Nikon|custom|nikon|nikon.com
Fujifilm|custom|fujifilm|fujifilm.com
Olympus|custom|olympus|olympus.com
Boston Scientific|custom|bostonscientific|bostonscientific.com
Stryker|custom|stryker|stryker.com
Baxter|custom|baxter|baxter.com
Becton Dickinson|custom|bd|bd.com
Zimmer Biomet|custom|zimmer|zimmerbiomet.com
Edwards Lifesciences|custom|edwards|edwards.com
Intuitive|custom|intuitive|intuitive.com
Dexcom|custom|dexcom|dexcom.com
ResMed|custom|resmed|resmed.com
Philips Health|custom|philips|philips.com
GE HealthCare|custom|gehealthcare|gehealthcare.com
Cerner|custom|cerner|oracle.com
Epic Systems|custom|epic|careers.epic.com
Veeva|custom|veeva|veeva.com
IQVIA|custom|iqvia|iqvia.com
Labcorp|custom|labcorp|labcorp.com
Quest Diagnostics|custom|quest|questdiagnostics.com
CVS Health|custom|cvshealth|cvshealth.com
Cigna|custom|cigna|cigna.com
Humana|custom|humana|humana.com
Elevance|custom|elevance|elevancehealth.com
Centene|custom|centene|centene.com
HCA|custom|hca|hcahealthcare.com
Kaiser|custom|kaiser|kaiserpermanente.org
Mayo Clinic|custom|mayo|mayoclinic.org
Cleveland Clinic|custom|clevelandclinic|clevelandclinic.org
NHS|custom|nhs|jobs.nhs.uk
WHO|custom|who|who.int
UNICEF|custom|unicef|unicef.org
World Bank|custom|worldbank|worldbank.org
IMF|custom|imf|imf.org
OECD|custom|oecd|oecd.org
European Commission|custom|ec|europa.eu
Red Cross|custom|redcross|redcross.org
Doctors Without Borders|custom|msf|msf.org
Amnesty|custom|amnesty|amnesty.org
Oxfam|custom|oxfam|oxfam.org
Save the Children|custom|savethechildren|savethechildren.org
BBC|custom|bbc|careers.bbc.co.uk
Reuters|custom|reuters|reuters.com
Bloomberg News|custom|bloomberg|bloomberg.com
The Economist|custom|economist|economistgroup.com
Financial Times|custom|ft|ft.com
New York Times|custom|nytimes|nytimes.com
Washington Post|custom|washingtonpost|washingtonpost.com
Wall Street Journal|custom|wsj|dowjones.com
Dow Jones|custom|dowjones|dowjones.com
Associated Press|custom|ap|ap.org
CNN|custom|cnn|cnn.com
NBC|custom|nbc|nbcunicareers.com
ABC|custom|abc|disney.com
CBS|custom|cbs|paramount.com
Paramount|custom|paramount|paramount.com
Sony Pictures|custom|sonypictures|sonypictures.com
Universal|custom|universal|nbcunicareers.com
Warner|custom|warner|wbd.com
Fox|custom|fox|foxcareers.com
Spotify Studios|custom|spotify|spotify.com
SoundCloud|custom|soundcloud|soundcloud.com
Bandcamp|custom|bandcamp|bandcamp.com
Patreon|custom|patreon|patreon.com
Substack|custom|substack|substack.com
Medium|custom|medium|medium.com
Quora|custom|quora|quora.com
Stack Overflow|custom|stackoverflow|stackoverflow.co
GitLab Jobs|custom|gitlab|about.gitlab.com
HashiCorp Jobs|custom|hashicorp|hashicorp.com
Docker|custom|docker|docker.com
Kubernetes|custom|cncf|cncf.io
Red Hat|custom|redhat|redhat.com
SUSE|custom|suse|suse.com
Canonical|custom|canonical|canonical.com
Elastic Jobs|custom|elastic|elastic.co
MongoDB Jobs|custom|mongodb|mongodb.com
Redis|custom|redis|redis.io
Confluent Jobs|custom|confluent|confluent.io
Databricks Jobs|custom|databricks|databricks.com
Snowflake Jobs|custom|snowflake|snowflake.com
dbt Labs|custom|dbtlabs|getdbt.com
Fivetran|custom|fivetran|fivetran.com
Airbyte|custom|airbyte|airbyte.com
Census|custom|census|getcensus.com
Hightouch|custom|hightouch|hightouch.com
Segment|custom|segment|segment.com
mParticle|custom|mparticle|mparticle.com
Braze|custom|braze|braze.com
Iterable|custom|iterable|iterable.com
Customer.io|custom|customerio|customer.io
Mailchimp|custom|mailchimp|mailchimp.com
SendGrid|custom|sendgrid|sendgrid.com
Twilio Jobs|custom|twilio|twilio.com
MessageBird|custom|messagebird|bird.com
Vonage|custom|vonage|vonage.com
RingCentral|custom|ringcentral|ringcentral.com
ZoomInfo|custom|zoominfo|zoominfo.com
Salesforce Jobs|custom|salesforce|salesforce.com
HubSpot Jobs|custom|hubspot|hubspot.com
Zendesk|custom|zendesk|zendesk.com
Freshdesk|custom|freshdesk|freshworks.com
ServiceNow Jobs|custom|servicenow|servicenow.com
Jira|custom|atlassian|atlassian.com
Monday|custom|monday|monday.com
Asana Jobs|custom|asana|asana.com
ClickUp|custom|clickup|clickup.com
Airtable Jobs|custom|airtable|airtable.com
Coda|custom|coda|coda.io
Miro|custom|miro|miro.com
Figma Jobs|custom|figma|figma.com
Sketch|custom|sketch|sketch.com
InVision|custom|invision|invisionapp.com
Webflow Jobs|custom|webflow|webflow.com
Framer|custom|framer|framer.com
Squarespace|custom|squarespace|squarespace.com
Wix|custom|wix|wix.com
WordPress|custom|automattic|automattic.com
Automattic|custom|automattic|automattic.com
Shopify Plus|custom|shopify|shopify.com
BigCommerce|custom|bigcommerce|bigcommerce.com
Magento|custom|adobe|adobe.com
Stripe Jobs|custom|stripe|stripe.com
Adyen Jobs|custom|adyen|adyen.com
Checkout.com|custom|checkout|checkout.com
Marqeta|custom|marqeta|marqeta.com
Plaid Jobs|custom|plaid|plaid.com
Column|custom|column|column.com
Mercury|custom|mercury|mercury.com
Brex Jobs|custom|brex|brex.com
Ramp Jobs|custom|ramp|ramp.com
Divvy|custom|divvy|divvy.com
Expensify|custom|expensify|expensify.com
Navan|custom|navan|navan.com
Gusto Jobs|custom|gusto|gusto.com
Rippling Jobs|custom|rippling|rippling.com
Deel Jobs|custom|deel|deel.com
Remote|custom|remote|remote.com
Oyster|custom|oyster|oysterhr.com
Papaya|custom|papaya|papayaglobal.com
Personio|custom|personio|personio.com
HiBob|custom|hibob|hibob.com
Lattice Jobs|custom|lattice|lattice.com
Culture Amp|custom|cultureamp|cultureamp.com
15Five|custom|15five|15five.com
Greenhouse|custom|greenhouse|greenhouse.io
Lever|custom|lever|lever.co
Ashby|custom|ashby|ashbyhq.com
SmartRecruiters|custom|smartrecruiters|smartrecruiters.com
iCIMS|custom|icims|icims.com
Workday Jobs|custom|workday|workday.com
`.trim();

const KINDS = new Set<AtsKind>([
  "greenhouse",
  "lever",
  "ashby",
  "smartrecruiters",
  "workday",
  "avature",
  "icims",
  "eightfold",
  "oracle",
  "taleo",
  "successfactors",
  "phenom",
  "custom",
]);

export function isAtsKind(value: string): value is AtsKind {
  return KINDS.has(value as AtsKind);
}

function parseLine(line: string): BoardRow {
  const [name = "", kind = "", slug = "", host = "", extra = ""] = line.split("|").map((part) => part.trim());
  if (!name || !isAtsKind(kind) || !host) throw new Error(`Bad board row: ${line}`);
  const endpoint = extra.startsWith("http") ? extra : "";
  const site = endpoint ? "" : extra;
  return { name, kind, slug, host, site, endpoint };
}

export const BOARD_ROWS: readonly BoardRow[] = LINES.split("\n").filter((line) => line.trim()).map(parseLine);

const JSON_KINDS = new Set<AtsKind>(["greenhouse", "lever", "ashby", "smartrecruiters"]);

/** Public JSON boards, in table order. Role-only search fans these out. */
export function jsonBoardRows(): readonly BoardRow[] {
  return BOARD_ROWS.filter((row) => JSON_KINDS.has(row.kind) && row.slug.length > 0);
}
