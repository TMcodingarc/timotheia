# Official contract addresses (generated)

Generated from the official contract list that the API serves at https://api.timotheia.com/.well-known/bull-contracts.json. Do not edit by hand. Check an address before you fund it: `GET https://api.timotheia.com/api/v1/verify?address=<address>&chain=<chain key>`, the block explorer (verified source) and https://timotheia.com.

Only the addresses listed here and in that file are official. Any other address is not an official Timotheia contract.

Generation: **current** takes new deals; **previous** is an earlier generation that still settles its own open items.

## Robinhood Chain (robinhood)

Chain id: 4663.

| contract | address | generation |
| --- | --- | --- |
| Escrow (delivery_vs_payment), v5 | [`0xb051549B70da74216468BdE2dbCBD0d7d2d5f5F9`](https://robinhoodchain.blockscout.com/address/0xb051549B70da74216468BdE2dbCBD0d7d2d5f5F9) | current |
| Escrow (delivery_vs_payment), earlier generation | [`0xd961cA37e339E14e0D3478383a252E218fe7aa4a`](https://robinhoodchain.blockscout.com/address/0xd961cA37e339E14e0D3478383a252E218fe7aa4a) | previous |
| Escrow (delivery_vs_payment), earlier generation | [`0xd685d39E7a3deF19E52B9AB09679b7452C23e20b`](https://robinhoodchain.blockscout.com/address/0xd685d39E7a3deF19E52B9AB09679b7452C23e20b) | previous |
| Escrow (delivery_vs_payment), earlier generation | [`0xD15dD54191d403156F7e29B6bD7637cEcE63E627`](https://robinhoodchain.blockscout.com/address/0xD15dD54191d403156F7e29B6bD7637cEcE63E627) | previous |
| Agreement (conditional settlement), v5 | [`0x68EA365B103f98392B1e5Be9f38d4AD47B5178Ed`](https://robinhoodchain.blockscout.com/address/0x68EA365B103f98392B1e5Be9f38d4AD47B5178Ed) | current |
| Agreement (conditional settlement), earlier generation | [`0x7AB58fAAe65eFCF0037635382cAA546EaC233DA6`](https://robinhoodchain.blockscout.com/address/0x7AB58fAAe65eFCF0037635382cAA546EaC233DA6) | previous |
| Stream (pay per second), v5 | [`0x80ad26c36aAcfC4b846B8B81AA2C7Acc762f9e39`](https://robinhoodchain.blockscout.com/address/0x80ad26c36aAcfC4b846B8B81AA2C7Acc762f9e39) | current |
| Stream (pay per second), earlier generation | [`0xF02aD48D7Ae63F17941E78AAF228C1450Db13891`](https://robinhoodchain.blockscout.com/address/0xF02aD48D7Ae63F17941E78AAF228C1450Db13891) | previous |
| Vesting (token locks), v5 | [`0x30A496Af9859375B67187ebcEb062a85CD1B057f`](https://robinhoodchain.blockscout.com/address/0x30A496Af9859375B67187ebcEb062a85CD1B057f) | current |
| Burner (buy-back) | [`0x5BCeC6E381dA592aabD723978926E8F917040f2c`](https://robinhoodchain.blockscout.com/address/0x5BCeC6E381dA592aabD723978926E8F917040f2c) | current |
| Treasury (fee recipient) | [`0x1B3b7abb6553a1bbc9B285E6ab3F2012e88e4d5f`](https://robinhoodchain.blockscout.com/address/0x1B3b7abb6553a1bbc9B285E6ab3F2012e88e4d5f) | current |

Fee signer: on chain: feeSigner() of the current Agreement contract above (also GET /api/v1/trust).

Settlement token (third party): USDG `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`.

## Base (base)

Chain id: 8453.

| contract | address | generation |
| --- | --- | --- |
| Escrow (delivery_vs_payment), v5 | [`0x09B8a527BB6a9F1bee5f5334ACD849011e9067BF`](https://basescan.org/address/0x09B8a527BB6a9F1bee5f5334ACD849011e9067BF) | current |
| Escrow (delivery_vs_payment), earlier generation | [`0x22b6bd2b101959c970130ccF6738981925419687`](https://basescan.org/address/0x22b6bd2b101959c970130ccF6738981925419687) | previous |
| Agreement (conditional settlement), v5 | [`0x6d2497adD067d06490b6D9Ed2a1F80710b4Ec404`](https://basescan.org/address/0x6d2497adD067d06490b6D9Ed2a1F80710b4Ec404) | current |
| Agreement (conditional settlement), earlier generation | [`0x81d4a3A3B4cDd43C32B14949A15521b4CE7A1391`](https://basescan.org/address/0x81d4a3A3B4cDd43C32B14949A15521b4CE7A1391) | previous |
| Stream (pay per second), v5 | [`0xe3A6e0e0bDf1A54805A645b16888D08fCB0db479`](https://basescan.org/address/0xe3A6e0e0bDf1A54805A645b16888D08fCB0db479) | current |
| Stream (pay per second), earlier generation | [`0x6AAcEE092c150BD901883167A9E2D328A476a03A`](https://basescan.org/address/0x6AAcEE092c150BD901883167A9E2D328A476a03A) | previous |
| Vesting (token locks), v5 | [`0x5B504B8Ec26A98eFd33Be15a9FC40e26De4ecaa4`](https://basescan.org/address/0x5B504B8Ec26A98eFd33Be15a9FC40e26De4ecaa4) | current |
| Treasury (fee recipient) | [`0x0C8b90A78510ACB7ed84F181609c0cAC4251A613`](https://basescan.org/address/0x0C8b90A78510ACB7ed84F181609c0cAC4251A613) | current |

Fee signer: on chain: feeSigner() of the current Agreement contract above (also GET /api/v1/trust).

Settlement token (third party): USDC `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`.

## HyperEVM (hyperevm)

Chain id: 999.

| contract | address | generation |
| --- | --- | --- |
| Escrow (delivery_vs_payment), v5 | [`0x486a62499A5BcbBf8897827203fc1e5B457a3ff1`](https://hyperevmscan.io/address/0x486a62499A5BcbBf8897827203fc1e5B457a3ff1) | current |
| Agreement (conditional settlement), v5 | [`0xa5d13b9DE1a8Ca7Afbc9De710C9202AD3663978a`](https://hyperevmscan.io/address/0xa5d13b9DE1a8Ca7Afbc9De710C9202AD3663978a) | current |
| Stream (pay per second), v5 | [`0xa18B1fE32BC1A3ad00245A10B360B180F8d1C837`](https://hyperevmscan.io/address/0xa18B1fE32BC1A3ad00245A10B360B180F8d1C837) | current |
| Vesting (token locks), v5 | [`0x31D18a93FB3e8a9E36E505f92ab7964b96AB3dBd`](https://hyperevmscan.io/address/0x31D18a93FB3e8a9E36E505f92ab7964b96AB3dBd) | current |
| Treasury (fee recipient) | [`0x0C8b90A78510ACB7ed84F181609c0cAC4251A613`](https://hyperevmscan.io/address/0x0C8b90A78510ACB7ed84F181609c0cAC4251A613) | current |

Fee signer: on chain: feeSigner() of the current Agreement contract above (also GET /api/v1/trust).

Settlement token (third party): USDC `0xb88339CB7199b77E23DB6E890353E22632Ba630f`.

## Arc (arc)

Chain id: 5042.

| contract | address | generation |
| --- | --- | --- |
| Escrow (delivery_vs_payment), v5 | [`0xb0C464CE5D45672EcDD6451508a50d4AE91D0C27`](https://explorer.arc.io/address/0xb0C464CE5D45672EcDD6451508a50d4AE91D0C27) | current |
| Agreement (conditional settlement), v5 | [`0x502035b1d7951e7827aDD7e7FCbfCbbafa3f77cA`](https://explorer.arc.io/address/0x502035b1d7951e7827aDD7e7FCbfCbbafa3f77cA) | current |
| Stream (pay per second), v5 | [`0x0D1207c7062E3Dc7537056bF325F96d899Ecb68F`](https://explorer.arc.io/address/0x0D1207c7062E3Dc7537056bF325F96d899Ecb68F) | current |
| Vesting (token locks), v5 | [`0x6AAcEE092c150BD901883167A9E2D328A476a03A`](https://explorer.arc.io/address/0x6AAcEE092c150BD901883167A9E2D328A476a03A) | current |
| Treasury (fee recipient) | [`0x0C8b90A78510ACB7ed84F181609c0cAC4251A613`](https://explorer.arc.io/address/0x0C8b90A78510ACB7ed84F181609c0cAC4251A613) | current |

Fee signer: on chain: feeSigner() of the current Agreement contract above (also GET /api/v1/trust).

Settlement token (third party): USDC `0x3600000000000000000000000000000000000000`.

## Ink (ink)

Chain id: 57073.

| contract | address | generation |
| --- | --- | --- |
| Escrow (delivery_vs_payment), v5 | [`0x6AAcEE092c150BD901883167A9E2D328A476a03A`](https://explorer.inkonchain.com/address/0x6AAcEE092c150BD901883167A9E2D328A476a03A) | current |
| Agreement (conditional settlement), v5 | [`0x22b6bd2b101959c970130ccF6738981925419687`](https://explorer.inkonchain.com/address/0x22b6bd2b101959c970130ccF6738981925419687) | current |
| Stream (pay per second), v5 | [`0x81d4a3A3B4cDd43C32B14949A15521b4CE7A1391`](https://explorer.inkonchain.com/address/0x81d4a3A3B4cDd43C32B14949A15521b4CE7A1391) | current |
| Vesting (token locks), v5 | [`0x41bdDb3962139d48348F02cEcE47aDF93d65F50a`](https://explorer.inkonchain.com/address/0x41bdDb3962139d48348F02cEcE47aDF93d65F50a) | current |
| Treasury (fee recipient) | [`0x0C8b90A78510ACB7ed84F181609c0cAC4251A613`](https://explorer.inkonchain.com/address/0x0C8b90A78510ACB7ed84F181609c0cAC4251A613) | current |

Fee signer: on chain: feeSigner() of the current Agreement contract above (also GET /api/v1/trust).

Settlement token (third party): USDC `0x2D270e6886d130D724215A266106e6832161EAEd`.

## Elysium (elysium)

Chain id: 99901.

| contract | address | generation |
| --- | --- | --- |
| Escrow (delivery_vs_payment), v5 | [`0xa9b958CfBBDbdBe2D4C34E42637acD8F9Ba89ea3`](https://elysium.kinetiq.xyz/explorer/address/0xa9b958CfBBDbdBe2D4C34E42637acD8F9Ba89ea3) | current |
| Escrow (delivery_vs_payment), earlier generation | [`0x8160d5E52972b04a82817d3ac2EE82725E9D88EC`](https://elysium.kinetiq.xyz/explorer/address/0x8160d5E52972b04a82817d3ac2EE82725E9D88EC) | previous |
| Agreement (conditional settlement), v5 | [`0xCF509c2eABBdf00870D731523cdC5469274d8C65`](https://elysium.kinetiq.xyz/explorer/address/0xCF509c2eABBdf00870D731523cdC5469274d8C65) | current |
| Agreement (conditional settlement), earlier generation | [`0x3773cD664764908DD6D4E2d08BEc913f4a72603A`](https://elysium.kinetiq.xyz/explorer/address/0x3773cD664764908DD6D4E2d08BEc913f4a72603A) | previous |
| Stream (pay per second), v5 | [`0x2131cF2Def4F08BfD39e8D21dDA3562cCbC55688`](https://elysium.kinetiq.xyz/explorer/address/0x2131cF2Def4F08BfD39e8D21dDA3562cCbC55688) | current |
| Stream (pay per second), earlier generation | [`0x07bDEDFf8F1b7C0F0344293CdEf8bd8fa86864E7`](https://elysium.kinetiq.xyz/explorer/address/0x07bDEDFf8F1b7C0F0344293CdEf8bd8fa86864E7) | previous |
| Vesting (token locks), v5 | [`0x49851CE64cE9FeBECE474411d4697343E40Fb50c`](https://elysium.kinetiq.xyz/explorer/address/0x49851CE64cE9FeBECE474411d4697343E40Fb50c) | current |
| Treasury (fee recipient) | [`0x0C8b90A78510ACB7ed84F181609c0cAC4251A613`](https://elysium.kinetiq.xyz/explorer/address/0x0C8b90A78510ACB7ed84F181609c0cAC4251A613) | current |

Fee signer: on chain: feeSigner() of the current Agreement contract above (also GET /api/v1/trust).

Settlement token (third party): USDC `0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65`.

## Solana (solana)

| contract | address | generation |
| --- | --- | --- |
| Escrow (delivery_vs_payment) program | [`6dvYHfL9gHLgvR3ZEcLMaZU7FxAnKA1mXi747bqEHYAC`](https://explorer.solana.com/address/6dvYHfL9gHLgvR3ZEcLMaZU7FxAnKA1mXi747bqEHYAC) | current |
| Agreement (conditional settlement) program | [`6uhj2rB3axeVpHrF4vye1o8nrPkCHHUKNL8HazqDVWvf`](https://explorer.solana.com/address/6uhj2rB3axeVpHrF4vye1o8nrPkCHHUKNL8HazqDVWvf) | current |
| Stream (pay per second) program | [`ADR7YQ9UobarqNUZ6hbxDxZgUysszWTSrbhmMWTbhJKt`](https://explorer.solana.com/address/ADR7YQ9UobarqNUZ6hbxDxZgUysszWTSrbhmMWTbhJKt) | current |
| Treasury (fee recipient) | [`ACyVmSDotAtUDsFLRc1Si7uicvUv32JUe6bDsdyEvEyA`](https://explorer.solana.com/address/ACyVmSDotAtUDsFLRc1Si7uicvUv32JUe6bDsdyEvEyA) | current |
| Fee signer | [`92CutUgJxhvgfwc9W2urXwJDtk3tpvusgf4HkdR9ky1h`](https://explorer.solana.com/address/92CutUgJxhvgfwc9W2urXwJDtk3tpvusgf4HkdR9ky1h) | current |

Settlement token (third party): USDC `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`.

## NEAR (near)

NEAR is listed for agent identity, reputation and bridge legs. There are no Timotheia contracts on NEAR: any NEAR account claiming to be a Timotheia escrow is not official.

Settlement token (third party): USDC `17208628f84f5d6ad33f0da3bbbeb27ffcb398eac501a31bd6ad2011e36133a1`.
