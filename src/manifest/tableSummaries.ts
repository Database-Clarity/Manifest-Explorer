/** One plain-English line per manifest table: what an entry is and what it is for. */
export const TABLE_SUMMARIES: Readonly<Record<string, string>> = {
  DestinyAchievementDefinition:
    'A platform achievement or trophy, with its name and description.',
  DestinyActivityDefinition:
    'An activity you can launch: where it takes place, what it needs, and what it rewards.',
  DestinyActivityDifficultyTierCollectionDefinition:
    'The difficulty tiers that an activity can be launched at.',
  DestinyActivityFamilyDefinition:
    'A group of related activities, with the traits and modifiers they share.',
  DestinyActivityGraphDefinition:
    'A map in the Director: its nodes and the activities they launch.',
  DestinyActivityInteractableDefinition:
    'An object in the world that launches an activity, and when it does.',
  DestinyActivityLoadoutRestrictionDefinition:
    'A rule that limits what can be equipped in an activity.',
  DestinyActivityModeDefinition:
    'A kind of play, such as Nightfall or Clash, that activities are filed under.',
  DestinyActivityModifierDefinition:
    'A modifier that changes how an activity plays, also called a skull.',
  DestinyActivitySelectableSkullCollectionDefinition:
    'Modifiers that players can pick from before they launch an activity.',
  DestinyActivitySelectableSkullExclusionGroupDefinition:
    'Selectable modifiers that cannot be active together.',
  DestinyActivitySkullCategoryDefinition:
    'A heading that activity modifiers are listed under.',
  DestinyActivitySkullCollectionDefinition:
    'A set of modifiers that activities use together.',
  DestinyActivitySkullSubcategoryDefinition:
    'A heading below a modifier category.',
  DestinyActivityTypeDefinition:
    'The label that an activity goes by, such as Strike or Raid.',
  DestinyArtDyeChannelDefinition:
    'A part of gear that shaders color; items name their dyes per channel.',
  DestinyArtDyeReferenceDefinition:
    'Connects the dye hash that items use to the dye itself.',
  DestinyArtifactDefinition:
    'A seasonal artifact: its tiers and the perks in each of them.',
  DestinyBondDefinition:
    'A bond, with the unlock it gives. Bungie leaves these fields empty.',
  DestinyBreakerTypeDefinition:
    'What stuns a kind of Champion, such as Stagger. Weapons and perks point here.',
  DestinyCharacterCustomizationCategoryDefinition:
    'A step of character creation, such as Face or Marking.',
  DestinyCharacterCustomizationOptionDefinition:
    'The looks that one race and body type can choose from.',
  DestinyChecklistDefinition:
    'Things to find or finish, such as region chests, with an entry for each.',
  DestinyClassDefinition:
    'A Guardian class: Titan, Hunter, or Warlock.',
  DestinyCollectibleDefinition:
    'The Collections entry of an item: where it comes from and how it is shown.',
  DestinyDamageTypeDefinition:
    'A damage type, such as Kinetic or Solar, with its icon and color.',
  DestinyDestinationDefinition:
    'A destination, such as the EDZ, and the areas in it.',
  DestinyEnergyTypeDefinition:
    'An armor energy type, such as Arc, with the stats for its capacity and cost.',
  DestinyEntitlementOfferDefinition:
    'An offer for paid content. Bungie leaves the key that would name it empty.',
  DestinyEquipableItemSetDefinition:
    'An armor set: its pieces and the bonuses for wearing several of them.',
  DestinyEquipmentSlotDefinition:
    'A slot on a character that gear is equipped to, such as Kinetic Weapon.',
  DestinyEventCardDefinition:
    'The card of an in-game event: its challenges, rewards, and ticket vendor.',
  DestinyFactionDefinition:
    'A faction, with its reputation track and vendors.',
  DestinyFireteamFinderActivityGraphDefinition:
    'A node in the list of activities that Fireteam Finder offers.',
  DestinyFireteamFinderActivitySetDefinition:
    'Activities that Fireteam Finder lists together, with their options.',
  DestinyFireteamFinderConstantsDefinition:
    'Settings that all of Fireteam Finder shares.',
  DestinyFireteamFinderLabelDefinition:
    'A tag that players put on a Fireteam Finder listing.',
  DestinyFireteamFinderLabelGroupDefinition:
    'A heading for Fireteam Finder tags.',
  DestinyFireteamFinderOptionDefinition:
    'A setting of a Fireteam Finder listing or search, and its values.',
  DestinyFireteamFinderOptionGroupDefinition:
    'A heading for Fireteam Finder settings.',
  DestinyGenderDefinition:
    'A gender of Guardians, which titles and body types refer to.',
  DestinyGlobalConstantsDefinition:
    'Hashes the whole game shares, such as the roots of Collections and Triumphs.',
  DestinyGuardianRankConstantsDefinition:
    'Settings that all Guardian Ranks share.',
  DestinyGuardianRankDefinition:
    'A Guardian Rank, with its number and the triumphs that lead to it.',
  DestinyIconDefinition:
    'The image layers that an icon is built from.',
  DestinyInventoryBucketDefinition:
    'A place that holds items, such as Kinetic Weapons, and how many fit in it.',
  DestinyInventoryItemConstantsDefinition:
    'Overlays and backgrounds that item icons share.',
  DestinyInventoryItemDefinition:
    'Any item: weapons and armor, but also perks, mods, shaders, and quests.',
  DestinyInventoryItemLiteDefinition:
    'A shorter copy of an item, which loads faster.',
  DestinyItemCategoryDefinition:
    'A category of items, such as Weapon or Auto Rifle. Items list theirs.',
  DestinyItemFilterDefinition:
    'The items that a filter in the game accepts. Bungie leaves these lists empty.',
  DestinyItemTierTypeDefinition:
    'A rarity, such as Legendary or Exotic.',
  DestinyLoadoutColorDefinition:
    'A background color for loadouts.',
  DestinyLoadoutConstantsDefinition:
    'Settings that all loadouts share, with the names, icons, and colors on offer.',
  DestinyLoadoutIconDefinition:
    'An icon for loadouts.',
  DestinyLoadoutNameDefinition:
    'A name for loadouts.',
  DestinyLocationDefinition:
    'A spot in the world that objectives and checklists point at.',
  DestinyLoreDefinition:
    'A lore text, as found on items and in lore books.',
  DestinyMaterialRequirementSetDefinition:
    'What an action costs, such as inserting a mod or pulling an item from Collections.',
  DestinyMedalTierDefinition:
    'A tier that medals are sorted into.',
  DestinyMetricDefinition:
    'A stat tracker for emblems, and the objective that it counts.',
  DestinyMilestoneDefinition:
    'A quest or weekly challenge that the game points to, and what it rewards.',
  DestinyObjectiveDefinition:
    'One goal of a quest, triumph, or other task: what to do and how often.',
  DestinyPlaceDefinition:
    'A planet, moon, or other world that holds destinations.',
  DestinyPlatformBucketMappingDefinition:
    'An internal link from a platform to a bucket. Bungie leaves its fields empty.',
  DestinyPlugSetDefinition:
    'A list of plugs that sockets share, such as the perks one weapon column can have.',
  DestinyPowerCapDefinition:
    'A power limit for gear. Items point here for each of their versions.',
  DestinyPresentationNodeDefinition:
    'A page in Collections, Triumphs, or a similar tree, and what is on it.',
  DestinyProgressionDefinition:
    'A track that fills up, such as a reputation, with its ranks and rewards.',
  DestinyProgressionLevelRequirementDefinition:
    'The level that an item requires, as a curve over the level of a progression.',
  DestinyProgressionMappingDefinition:
    'A name for progressions that gain progress together.',
  DestinyRaceDefinition:
    'A Guardian race: Human, Awoken, or Exo.',
  DestinyRecordDefinition:
    'A triumph, catalyst, contract, or other tracked goal, with its objectives and rewards.',
  DestinyReportReasonCategoryDefinition:
    'A category in the menu for reporting players, and its reasons.',
  DestinyRewardAdjusterPointerDefinition:
    'Bungie publishes no entries in this table.',
  DestinyRewardAdjusterProgressionMapDefinition:
    'Bungie publishes no entries in this table.',
  DestinyRewardItemListDefinition:
    'An internal list of rewards. Bungie publishes only its hash and index.',
  DestinyRewardMappingDefinition:
    'An internal link between rewards. Bungie leaves its fields empty.',
  DestinyRewardSourceDefinition:
    'A label for where items come from, such as a raid or a vendor.',
  DestinySackRewardItemListDefinition:
    'An internal list of sack rewards. Bungie publishes only its hash and index.',
  DestinySandboxPatternDefinition:
    'The in-game setup of a weapon, such as its weapon type.',
  DestinySandboxPerkDefinition:
    'An effect that items grant. Perks and mods point here for what they do.',
  DestinySeasonDefinition:
    'A season or episode: its dates, rewards pass, artifact, and seal.',
  DestinySeasonPassDefinition:
    'A rewards pass, with the progressions that fill it.',
  DestinySocialCommendationDefinition:
    'A commendation that players can give each other.',
  DestinySocialCommendationNodeDefinition:
    'A heading for commendations, with its color and icon.',
  DestinySocketCategoryDefinition:
    'A heading that the sockets of an item are grouped under, such as Weapon Perks.',
  DestinySocketTypeDefinition:
    'The rules of a socket: which plugs fit, what they cost, and when it is shown.',
  DestinyStatDefinition:
    'A stat, such as Range or Health. Items and perks point here for the ones they change.',
  DestinyStatGroupDefinition:
    'How the raw stats of an item turn into the numbers that the game shows.',
  DestinyTraitDefinition:
    'A tag for items and other entries, such as an item type or a foundry.',
  DestinyUnlockCountMappingDefinition:
    'An internal link to an unlock value. Bungie leaves its fields empty.',
  DestinyUnlockDefinition:
    'A switch that is on or off for a player, which conditions in the game check.',
  DestinyUnlockEventDefinition:
    'An internal event that changes unlocks. Bungie leaves its fields empty.',
  DestinyUnlockExpressionMappingDefinition:
    'An internal condition on unlocks. Bungie publishes only its hash and index.',
  DestinyUnlockValueDefinition:
    'A number that the game keeps for a player, which conditions check.',
  DestinyVendorDefinition:
    'A vendor or kiosk: what it sells, what that costs, and where to find it.',
  DestinyVendorGroupDefinition:
    'A heading that vendors are listed under.',
};
