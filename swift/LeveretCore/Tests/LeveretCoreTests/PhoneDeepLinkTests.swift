import Foundation
import LeveretCore
import Testing

@Test(arguments: [
    ("leveret://today", PhoneDeepLink.today),
    ("leveret://plan", PhoneDeepLink.plan),
    ("leveret://runs", PhoneDeepLink.runs),
    ("leveret://fitness", PhoneDeepLink.fitness),
    ("leveret://fitness/", PhoneDeepLink.fitness),
    ("LEVERET://Plan", PhoneDeepLink.plan),
])
func aTabLinkOpensItsTab(text: String, tab: PhoneDeepLink) throws {
    let url = try #require(URL(string: text))
    #expect(PhoneDeepLink.tab(for: url) == tab)
}

@Test(arguments: [
    "leveret://settings",
    "leveret://plan/week",
    "leveret:",
    "https://leveret.run/plan",
    "other://plan",
    "leveret://user@runs",
    "leveret://user:secret@runs",
    "leveret://runs:345",
    "leveret://user@runs:345",
    "leveret://runs?tab=plan",
    "leveret://runs#plan",
    "leveret://runs//",
])
func anotherLinkGivesNil(text: String) throws {
    let url = try #require(URL(string: text))
    #expect(PhoneDeepLink.tab(for: url) == nil)
}

@Test func eachTabLinkParsesToItsTab() throws {
    for tab in PhoneDeepLink.allCases {
        let url = try #require(URL(string: tab.link))
        #expect(PhoneDeepLink.tab(for: url) == tab)
    }
}
