"""Collect public pregame evidence and rank both sides at the quoted buy price."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo
import json
import math
import re
import subprocess

ET = ZoneInfo('America/New_York')
ESPN = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/'
MARKET = 'https://gateway.polymarket.us/v1/markets'
ALIASES = {'gs':'gsw','ny':'nyk','no':'nop','sa':'sas','wsh':'was','utah':'uta'}
ABSENCE = {'out':1,'doubtful':.75,'questionable':.5,'day-to-day':.35,'probable':.1}
CAP = re.compile(r'(?:will be limited to|will be capped at|will have a limit of) (\d{1,2}) minutes', re.I)
OUT = Path(__file__).resolve().parents[1]/'docs/data/nba'

def get(url, optional=False):
    try:
        return json.loads(subprocess.check_output(['curl','-fsSL','--max-time','18','--retry','2',url]))
    except (subprocess.CalledProcessError, ValueError):
        if optional:
            return {}
        raise

def code(s):
    return ALIASES.get(s.lower(),s.lower())

def instant(s):
    return datetime.fromisoformat(s.replace('Z','+00:00'))

def best_prices(codes, day, start):
    slug = f'aec-nba-{code(codes[0])}-{code(codes[1])}-{day}'
    for m in get(MARKET+'?slug='+slug,True).get('markets',[]):
        if (m.get('slug') != slug or m.get('sportsMarketType') != 'basketball_team_full_game_winner'
                or m.get('status') != 'MARKET_STATUS_OPEN' or not m.get('gameStartTime')
                or abs((instant(m['gameStartTime'])-start).total_seconds())>3600):
            continue
        sides = {s['long']:code(s.get('team',{}).get('abbreviation','')) for s in m['marketSides'] if s.get('tradable')}
        if set(sides)!={True,False} or set(sides.values())!={code(c) for c in codes}:
            continue
        book = get(MARKET+'/'+slug+'/bbo',True).get('marketData',{})
        if book.get('state')!='MARKET_STATE_OPEN' or book.get('marketSlug')!=slug:
            continue
        prices = {}
        for long,key,depth in [(True,'bestAsk','askDepth'),(False,'bestBid','bidDepth')]:
            px = book.get(key) or {}
            if px.get('currency')=='USD' and float(book.get(depth) or 0)>0:
                value = float(px['value'])
                if 0<value<1:
                    prices[sides[long]] = round(value if long else 1-value,4)
        return prices
    return {}

def player(report, team, year, games, now):
    athlete = report['athlete']
    note = ' '.join(filter(None,[report.get('shortComment'),report.get('longComment')]))
    date = report.get('date')
    recent = date and timedelta() <= now-instant(date) <= timedelta(hours=36)
    match = CAP.search(note) if recent else None
    cap = int(match[1]) if match else None
    item = dict(name=athlete['displayName'],status=report['status'],note=note,date=date,cap=cap)
    aid = athlete.get('id') or next((m[1] for link in athlete.get('links',[]) if (m:=re.search(r'/id/(\d+)',link['href']))),None)
    if not aid or not games:
        return item,0
    stats = get(f'https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/{aid}/stats',True)
    for cat in stats.get('categories',[]):
        if 'avgMinutes' not in cat['names']:
            continue
        for row in cat['statistics']:
            if str(row.get('teamId'))!=team or row['season']['year']!=year:
                continue
            fields = dict(zip(cat['names'],row['stats']))
            try:
                mpg,points,played = [float(fields[k]) for k in ('avgMinutes','avgPoints','gamesPlayed')]
            except (KeyError,ValueError):
                continue
            available = 1-ABSENCE.get(report['status'].lower(),0)
            if cap and mpg:
                available *= min(1,cap/mpg)
            value = min(4,max(0,.20*(points-.30*mpg)))
            shift = value*min(0,available-min(1,played/games))
            item.update(mpg=mpg,shift=round(shift,2))
            return item,shift
    return item,0

def build():
    now = datetime.now(timezone.utc)
    day = now.astimezone(ET).date()
    board = get(ESPN+'scoreboard?dates='+day.strftime('%Y%m%d'))
    stand = get('https://site.api.espn.com/apis/v2/sports/basketball/nba/standings')
    data = {e['team']['id']:{s['name']:s.get('value') for s in e['stats']}
            for c in stand['children'] for e in c['standings']['entries']}
    reports = get(ESPN+'injuries',True)
    groups = {g['id']:g['injuries'] for g in reports.get('injuries',[])}
    games = []
    for e in board['events']:
        start = instant(e['date'])
        if start<=now or start.astimezone(ET).date()!=day or e['status']['type']['name']!='STATUS_SCHEDULED':
            continue
        comp = e['competitions'][0]
        clubs = sorted(comp['competitors'],key=lambda c:c['homeAway'])
        prices = best_prices([c['team']['abbreviation'] for c in clubs],day,start)
        summary = get(ESPN+'summary?event='+e['id'],True)
        teams,ratings = [],[]
        for c in clubs:
            t = c['team']
            year = e['season']['year']
            stats = data.get(t['id'],{}) if year==stand['season']['year'] else {}
            n = int(stats.get('wins',0)+stats.get('losses',0))
            with ThreadPoolExecutor(6) as pool:
                rows = list(pool.map(lambda r:player(r,t['id'],year,n,now),groups.get(t['id'],[])))
            shift = sum(x[1] for x in rows)
            ratings.append(stats['pointDifferential']/(n+10)+shift if n and 'pointDifferential' in stats else None)
            teams.append(dict(name=t['displayName'],code=t['abbreviation'],ask=prices.get(code(t['abbreviation'])),
                              games=n,shift=round(shift,2),injuries=[x[0] for x in rows]))
        home = None
        blended = False
        if None not in ratings:
            margin = ratings[1]-ratings[0]+(0 if comp.get('neutralSite') else 2)
            home = .5*(1+math.erf(margin/(12*math.sqrt(2))))
            pred = (summary.get('predictor') or {}).get('homeTeam',{})
            if pred.get('id')==clubs[1]['team']['id'] and pred.get('gameProjection') is not None:
                home = (home+float(pred['gameProjection'])/100)/2
                blended = True
        for i,t in enumerate(teams):
            t['p'] = None if home is None else round(home if i else 1-home,5)
            t['edge'] = round(t['p']-t['ask'],5) if None not in (t['ask'],t['p']) else None
        games.append(dict(id=e['id'],start=e['date'],teams=teams,blended=blended))
    games.sort(key=lambda g:max((t['edge'] for t in g['teams'] if t['edge'] is not None),default=-2),reverse=True)
    result = dict(day=str(day),asOf=now.isoformat(),injuryFeed='injuries' in reports,games=games)
    OUT.mkdir(parents=True,exist_ok=True)
    payload = json.dumps(result,indent=2,ensure_ascii=False)+'\n'
    (OUT/'latest.json').write_text(payload)
    archive = OUT/(str(day)+'.json')
    if not archive.exists():
        archive.write_text(payload)

if __name__=='__main__':
    build()
