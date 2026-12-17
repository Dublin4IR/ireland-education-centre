import { getCounts, getSettings } from '../../../site/data'
import { HomeView } from '../../../site/views'

export default async function Home() {
  return <HomeView settings={await getSettings()} counts={await getCounts()} />
}
