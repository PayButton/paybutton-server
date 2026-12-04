import { filterAddressesBySearch } from 'utils/index'

describe('filterAddressesBySearch', () => {
  const addresses = [
    'ecash:qrmm7ed0px8tydrlhgvu3putwpwzlfyr0uzfc0slxp',
    'ecash:qzqh7rwaq9zm4zcv40lh9c9u50gy07gces5kxku0vd',
    'bitcoincash:qzcnygsu2v56gdsm798y59u0ka6t5llv4gvsq563cv'
  ]

  it('keeps every address for an empty or blank query', () => {
    expect(filterAddressesBySearch(addresses, '')).toEqual(addresses)
    expect(filterAddressesBySearch(addresses, '   ')).toEqual(addresses)
  })

  it('matches a full prefixed address', () => {
    expect(filterAddressesBySearch(addresses, addresses[1])).toEqual([addresses[1]])
  })

  it('matches a fragment, ignoring case and surrounding spaces', () => {
    expect(filterAddressesBySearch(addresses, '  U0VD ')).toEqual([addresses[1]])
    expect(filterAddressesBySearch(addresses, 'ecash:')).toEqual([addresses[0], addresses[1]])
  })

  it('matches an address without its prefix', () => {
    expect(filterAddressesBySearch(addresses, 'qzcnygsu2v56gdsm798y59u0ka6t5llv4gvsq563cv')).toEqual([addresses[2]])
  })

  it('returns nothing when no address matches', () => {
    expect(filterAddressesBySearch(addresses, 'nomatch')).toEqual([])
  })
})
