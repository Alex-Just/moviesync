// Exact official-client query documents: changing fields can invalidate Kinopoisk's allowlist.
// Android: ru.kinopoisk 7.107.4, copied verbatim via KinoUltraBoxd services/kinopoiskQueries.ts
// (source: https://raw.githubusercontent.com/etolstoy/KinoUltraBoxd/main/KinoUltraBoxd/services/kinopoiskQueries.ts).
export const KP_MOBILE_QUERY =
  "query FoldersMobileRatedOrWatchedMoviesBySocialAlias($socialAlias: UserSocialAliasInput!, $moviesOffset: Int!, $moviesLimit: Int!, $includeMovieTops: Boolean!, $includeMovieRating: Boolean!, $includeSeriesSeasonsCount: Boolean!, $includeFilmDuration: Boolean!, $includeMovieHorizontalCover: Boolean!, $includeMovieHorizontalLogo: Boolean!, $includeMovieRightholderForPoster: Boolean!, $includeAvailabilityOptions: Boolean!, $includeMovieUserVote: Boolean!, $includeMovieUserPlannedToWatch: Boolean!, $includeMovieUserFolders: Boolean!, $includeMovieUserWatched: Boolean!, $includeMovieUserNotInterested: Boolean!, $includeMovieContentFeatures: Boolean!, $includeMovieOnlyClientSupportedContentFeatures: Boolean, $includeMovieViewOption: Boolean!, $includeMovieTop250: Boolean!, $includePlannedToWatchRating: Boolean! = false , $purchaseOptionsContext: BillingFeatureClientContextInput!, $includeMoviePurchaseOptions: Boolean!, $includeTrialCutInfo: Boolean!, $includeTicketOption: Boolean!, $includeMovieReleaseDate: Boolean!) { userProfileBySocialAlias(socialAlias: $socialAlias) { __typename ...foldersMobileRatedOrWatchedReactionsMoviesFragment } }  fragment movieYearsFragment on Movie { __typename ... on VideoInterface { productionYear(override: OTT_WHEN_EXISTS) } ... on Series { fallbackYear: productionYear releaseYears { start end } } }  fragment movieTopsFragment on Movie { ratingLists { top10 { position movieListSlug } top250 @include(if: $includeMovieTop250) { position movieListSlug } } }  fragment imageFragment on Image { avatarsUrl fallbackUrl }  fragment baseMoviePostersFragment on MoviePosters { vertical(override: OTT_WHEN_EXISTS) { __typename ...imageFragment } verticalWithRightholderLogo { __typename ...imageFragment } horizontal { __typename ...imageFragment } horizontalWithRightholderLogo { __typename ...imageFragment } }  fragment movieIntroPostersFragment on MoviePosters { verticalIntro { __typename ...imageFragment } verticalIntroWithRightholderLogo { __typename ...imageFragment } horizontalIntro { __typename ...imageFragment } horizontalIntroWithRightholderLogo { __typename ...imageFragment } }  fragment moviePostersFragment on MoviePosters { __typename ...baseMoviePostersFragment ...movieIntroPostersFragment }  fragment imageWithSizeFragment on Image { __typename ...imageFragment origSize { width height } }  fragment titleFragment on Title { localized original }  fragment genreFragment on Genre { id name }  fragment countryFragment on Country { id name }  fragment ratingValueFragment on RatingValue { isActive count value(precision: 1) }  fragment ratingFragment on Rating { kinopoisk { __typename ...ratingValueFragment } plannedToWatch @include(if: $includePlannedToWatchRating) { __typename ...ratingValueFragment } }  fragment movieViewOptionPurchasedSubscriptionFragment on ViewOption { purchasedSubscriptionTextId purchasedSubscriptionName }  fragment availabilityAnnounceFragment on AvailabilityAnnounce { announcePromise availabilityDate type }  fragment movieContentPackageFragment on ContentPackage { billingFeatureName }  fragment currencyFragment on Currency { symbol currencyCode }  fragment moneyAmountFragment on MoneyAmount { amount currency { __typename ...currencyFragment } }  fragment movieViewOptionTrialCutInfoFragment on TrialCutInfo { texts { title subTitle buttonText } token type }  fragment movieViewOptionSummaryFragment on ViewOption { __typename type purchasabilityStatus isWatchableOnDeviceInCurrentRegion: isWatchable(filter: { anyDevice: false anyRegion: false } ) buttonText ...movieViewOptionPurchasedSubscriptionFragment availabilityAnnounce { __typename ...availabilityAnnounceFragment } contentPackageToBuy { __typename ...movieContentPackageFragment } contentPackageToUnfreeze { __typename ...movieContentPackageFragment } transactionalPrice { __typename ...moneyAmountFragment } transactionalMinimumPrice { __typename ...moneyAmountFragment } priceWithTotalDiscount { __typename ...moneyAmountFragment } optionMonetizationModels watchabilityStatus watchabilityExpirationTime promotionActionType downloadabilityStatus purchaseOptions(clientContext: $purchaseOptionsContext) @include(if: $includeMoviePurchaseOptions) { billingFeatureNames target } trialCutInfo @include(if: $includeTrialCutInfo) { __typename ...movieViewOptionTrialCutInfoFragment } purchaseOptionCustomProperties @include(if: $includeMoviePurchaseOptions) }  fragment movieAvailabilityOptionsFragment on AvailabilityOptions { options { __typename ... on PreOrderOption { details { __typename ... on PreOrderPurchasableDetails { availabilityDate price { __typename ...moneyAmountFragment } originalPrice { __typename ...moneyAmountFragment } discount { percent } purchaseItemId } ... on PreOrderPurchasedDetails { availabilityDate } } } } }  fragment restrictionFragment on Restriction { age mpaa }  fragment incompleteDateFragment on IncompleteDate { date accuracy }  fragment voteFragment on Vote { value }  fragment movieUserVoteFragment on MovieUserData { voting { __typename ...voteFragment } }  fragment movieFolderFragment on Folder { id name public }  fragment movieUserFoldersFragment on MovieUserData { userFolders { items { __typename ...movieFolderFragment } total } }  fragment movieUserWatchedFragment on MovieUserData { watchStatuses { watched { value } } }  fragment movieUserNotInterestedFragment on MovieUserData { watchStatuses { notInterested { value } } }  fragment movieContentFeaturesFragment on Ott { preview { features(filter: { layout: OTT_TITLE_CARD onlyClientSupported: $includeMovieOnlyClientSupportedContentFeatures } ) { group alias displayName } } }  fragment payOfferFragment on PayOffer { button { badge { text icon { __typename ...imageFragment } } disclaimer { text link } } selectorLink }  fragment movieTicketOptionFragment on Movie { ticketOption { purchasable releaseAnnounce { available releaseDate { __typename ...incompleteDateFragment } } payOffer { __typename ...payOfferFragment } } }  fragment movieDurationFragment on Movie { ott { preview { __typename ... on OttPreview_AbstractVideo { duration } } } }  fragment movieSummaryFragment on Movie { __typename id contentId url ...movieYearsFragment ...movieTopsFragment @include(if: $includeMovieTops) gallery { posters { __typename ...moviePostersFragment } logos @include(if: $includeMovieRightholderForPoster) { rightholderForPoster { __typename ...imageFragment } } logos @include(if: $includeMovieHorizontalLogo) { horizontal { __typename ...imageWithSizeFragment } } covers @include(if: $includeMovieHorizontalCover) { horizontal { __typename ...imageFragment } } } title { __typename ...titleFragment } genres { __typename ...genreFragment } countries { __typename ...countryFragment } rating @include(if: $includeMovieRating) { __typename ...ratingFragment } viewOption @include(if: $includeMovieViewOption) { __typename ...movieViewOptionSummaryFragment } availabilityOptions @include(if: $includeAvailabilityOptions) { __typename ...movieAvailabilityOptionsFragment } restriction { __typename ...restrictionFragment } distribution @include(if: $includeMovieReleaseDate) { worldPremiere { incompleteDate { __typename ...incompleteDateFragment } } releases(limit: 1) { items { date { __typename ...incompleteDateFragment } } } } movieUserVote: userData @include(if: $includeMovieUserVote) { __typename ...movieUserVoteFragment } movieUserPlannedToWatch: userData @include(if: $includeMovieUserPlannedToWatch) { isPlannedToWatch } movieUserFolders: userData @include(if: $includeMovieUserFolders) { __typename ...movieUserFoldersFragment } movieUserWatched: userData @include(if: $includeMovieUserWatched) { __typename ...movieUserWatchedFragment } movieUserNotInterested: userData @include(if: $includeMovieUserNotInterested) { __typename ...movieUserNotInterestedFragment } movieContentFeatures: ott @include(if: $includeMovieContentFeatures) { __typename ...movieContentFeaturesFragment } ... on Series @include(if: $includeSeriesSeasonsCount) { seasonsCount: seasons(offset: 0, limit: 0) { total } } ...movieTicketOptionFragment @include(if: $includeTicketOption) ...movieDurationFragment @include(if: $includeFilmDuration) }  fragment foldersMobileMovieDurationFragment on Movie { __typename ... on Film { duration: duration } ... on Video { duration: duration } ... on MiniSeries { duration: seriesDuration } ... on TvSeries { duration: seriesDuration } ... on TvShow { duration: seriesDuration } }  fragment foldersMobileRatedOrWatchedReactionsMoviesFragment on UserProfile { userData { movieReactions(includeTypes: [VOTE,WATCHED], offset: $moviesOffset, limit: $moviesLimit) { offset limit total items { movie { __typename ...movieSummaryFragment ...foldersMobileMovieDurationFragment } reactions(includeTypes: [VOTE,WATCHED]) { __typename ... on Vote { value votedAt } ... on Watched { watched updatedAt } } } } } }";

export const KINOPOISK_GRAPHQL_URL = "https://graphql.kinopoisk.ru/graphql/";
export const KP_MOBILE_OPERATION =
  "FoldersMobileRatedOrWatchedMoviesBySocialAlias";
export const KP_VOTE_OPERATION = "MovieSetVote";

// Exact official mutation document (including __typename selections and
// formatting); Kinopoisk's GraphQL gateway rejects altered documents.
// Cross-checked against Smokelweiss/MovieRatingSync (extension/content.js).
export const KP_VOTE_MUTATION =
  "mutation MovieSetVote($movieId: Long!, $rate: Int!) {\n" +
  "  movie {\n" +
  "    vote {\n" +
  "      set(input: {movieId: $movieId, rate: $rate}) {\n" +
  "        error {\n" +
  "          message\n" +
  "          __typename\n" +
  "        }\n" +
  "        status\n" +
  "        __typename\n" +
  "      }\n" +
  "      __typename\n" +
  "    }\n" +
  "    __typename\n" +
  "  }\n" +
  "}\n";

export function kpMobileVariables(
  alias: string,
  offset: number,
): Record<string, unknown> {
  return {
    includeMovieTops: false,
    includeMovieRating: false,
    includeSeriesSeasonsCount: false,
    includeFilmDuration: false,
    includeMovieHorizontalCover: false,
    includeMovieHorizontalLogo: false,
    includeMovieRightholderForPoster: false,
    includeAvailabilityOptions: false,
    includeMovieUserVote: false,
    includeMovieUserPlannedToWatch: false,
    includeMovieUserFolders: false,
    includeMovieUserWatched: false,
    includeMovieUserNotInterested: false,
    includeMovieContentFeatures: false,
    includeMovieOnlyClientSupportedContentFeatures: false,
    includeMovieViewOption: false,
    includeMovieTop250: false,
    includePlannedToWatchRating: false,
    includeMoviePurchaseOptions: false,
    includeTrialCutInfo: false,
    includeTicketOption: false,
    includeMovieReleaseDate: false,
    purchaseOptionsContext: {},
    socialAlias: { socialAlias: alias },
    moviesLimit: 20,
    moviesOffset: offset,
  };
}
