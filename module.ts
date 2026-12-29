import { appRoot } from '@prisma/composer';
import { publicUrl, rawPostgres } from '@prisma/composer-prisma-cloud';
import gamesweb from './service.ts';

const REGION_APP_NAMES: Record<string, string> = {
  'us-east-1': 'jae-games-us-east-1',
  'us-west-1': 'jae-games-us-west-1',
  'eu-west-3': 'jae-games-eu-west-3',
  'eu-central-1': 'jae-games',
  'ap-northeast-1': 'jae-games-ap-northeast-1',
  'ap-southeast-1': 'jae-games-ap-southeast-1',
};

const appName = REGION_APP_NAMES[process.env.PRISMA_REGION ?? 'eu-central-1'] ?? 'jae-games';

export default appRoot(appName, ({ provision }) => {
  const db = provision(rawPostgres({ name: 'snakedb' }));
  const web = provision(gamesweb, { deps: { db } });
  provision(publicUrl({
    id: 'weburl',
    url: publicUrl.prismaBuild(),
    target: web.http,
  }));
  if (appName === 'jae-games') {
    provision(publicUrl({
      id: 'gamesdomain',
      url: publicUrl.hostname('games.justanother.engineer'),
      target: web.http,
    }));
  }
});
