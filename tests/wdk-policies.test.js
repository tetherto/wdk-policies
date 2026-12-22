'use strict'

import { beforeEach, describe, expect, jest, test } from '@jest/globals'

import WalletManager from '@tetherto/wdk-wallet'

import WDK from '@tetherto/wdk'

import WdkPolicies, { DEFAULT_POLICY_EXCLUSIONS, PolicyConfigurationError } from '../index.js'

const SEED_PHRASE = 'cook voyage document eight skate token alien guide drink uncle term abuse'

const PATH = "m/44'/60'/0'/0/0"
const RECIPIENT = '0x1111111111111111111111111111111111111111'

const DUMMY_TX_HASH = '0xdummy-tx-hash'

const sendTransactionMock = jest.fn()
const getAccountMock = jest.fn()
const conditionMock = jest.fn()

const WalletManagerMock = jest.fn().mockImplementation(() => {
  return Object.create(WalletManager.prototype, {
    getAccount: { value: getAccountMock },
    dispose: { value: jest.fn() }
  })
})

class DummyReadOnlyAccount {
  constructor () {
    this.path = PATH
    this.index = 0
  }

  async getAddress () {
    return '0xdummy-address'
  }

  async waitForTransaction (hash) {
    return { hash }
  }
}

class DummyAccount extends DummyReadOnlyAccount {
  async sendTransaction (tx) {
    return await sendTransactionMock(tx)
  }

  async toReadOnlyAccount () {
    return new DummyReadOnlyAccount()
  }
}

const SMALL_SENDS = {
  id: 'small-sends',
  name: 'small sends',
  scope: 'project',
  wallet: 'ethereum',
  rules: [{ name: 'up to 100', operation: 'sendTransaction', action: 'ALLOW', conditions: [({ args }) => args[0].value <= 100n] }]
}

describe('WdkPolicies', () => {
  let wdk

  beforeEach(() => {
    sendTransactionMock.mockReset().mockResolvedValue({ hash: DUMMY_TX_HASH })
    getAccountMock.mockReset().mockImplementation(async () => new DummyAccount())
    conditionMock.mockReset()

    wdk = new WDK(SEED_PHRASE)
      .registerWallet('ethereum', WalletManagerMock, {})
      .registerWallet('ton', WalletManagerMock, {})
  })

  describe('constructor', () => {
    test('should throw if the options bag has an unrecognized key', () => {
      expect(() => new WdkPolicies({ unknownEngineOption: true })).toThrow(PolicyConfigurationError)
      expect(() => new WdkPolicies({ unknownEngineOption: true })).toThrow('WDK options: Unrecognized key: "unknownEngineOption"')
    })
  })

  describe('attach', () => {
    const DENIED_SEND_MESSAGE = "Policy violation: 'sendTransaction' was denied because no policy rule explicitly allowed it."

    test('should govern the accounts of the attached wallets', async () => {
      new WdkPolicies().attach(wdk, 'ethereum').register(SMALL_SENDS)

      const account = await wdk.getAccount('ethereum', 0)

      const result = await account.sendTransaction({ to: RECIPIENT, value: 100n })

      await expect(account.sendTransaction({ to: RECIPIENT, value: 101n })).rejects.toThrow(DENIED_SEND_MESSAGE)

      expect(sendTransactionMock).toHaveBeenCalledTimes(1)
      expect(sendTransactionMock).toHaveBeenCalledWith({ to: RECIPIENT, value: 100n })
      expect(result).toEqual({ hash: DUMMY_TX_HASH })
    })

    test('should let waitForTransaction through when a policy only allows sends', async () => {
      new WdkPolicies().attach(wdk, 'ethereum').register(SMALL_SENDS)

      const account = await wdk.getAccount('ethereum', 0)

      const result = await account.waitForTransaction(DUMMY_TX_HASH)

      expect(result).toEqual({ hash: DUMMY_TX_HASH })
    })

    test('should install one middleware when the same wallet is attached twice', async () => {
      conditionMock.mockReturnValue(true)

      new WdkPolicies().attach(wdk, 'ethereum').attach(wdk, 'ethereum').register({ ...SMALL_SENDS, rules: [{ ...SMALL_SENDS.rules[0], conditions: [conditionMock] }] })

      const account = await wdk.getAccount('ethereum', 0)

      await account.sendTransaction({ to: RECIPIENT, value: 1n })

      expect(conditionMock).toHaveBeenCalledTimes(1)
      expect(conditionMock).toHaveBeenCalledWith(expect.objectContaining({ operation: 'sendTransaction', wallet: 'ethereum', args: [{ to: RECIPIENT, value: 1n }] }))
      expect(sendTransactionMock).toHaveBeenCalledWith({ to: RECIPIENT, value: 1n })
    })

    test('should govern the accounts of every wallet attached in one call', async () => {
      new WdkPolicies().attach(wdk, 'ethereum', 'ton').register({ ...SMALL_SENDS, wallet: ['ethereum', 'ton'] })

      const ethereumAccount = await wdk.getAccount('ethereum', 0)

      const tonAccount = await wdk.getAccount('ton', 0)

      await expect(ethereumAccount.sendTransaction({ to: RECIPIENT, value: 101n })).rejects.toThrow(DENIED_SEND_MESSAGE)
      await expect(tonAccount.sendTransaction({ to: RECIPIENT, value: 101n })).rejects.toThrow(DENIED_SEND_MESSAGE)

      expect(sendTransactionMock).not.toHaveBeenCalled()
    })

    test('should hand a middleware registered after attach the governed account', async () => {
      new WdkPolicies().attach(wdk, 'ethereum').register(SMALL_SENDS)

      wdk.registerMiddleware('ethereum', (account) => {
        account.extra = () => {}
      })

      await expect(wdk.getAccount('ethereum', 0)).rejects.toThrow("Cannot define 'extra' on a policy-governed account: accessors and functions are refused.")
    })

    test('should leave the accounts of wallets that are not attached untouched', async () => {
      new WdkPolicies().attach(wdk, 'ethereum').register({ ...SMALL_SENDS, wallet: undefined })

      const account = await wdk.getAccount('ton', 0)

      const result = await account.sendTransaction({ to: RECIPIENT, value: 500n })

      expect(sendTransactionMock).toHaveBeenCalledWith({ to: RECIPIENT, value: 500n })
      expect(result).toEqual({ hash: DUMMY_TX_HASH })
    })

    test('should throw if a wallet is not registered on the wdk', () => {
      const policies = new WdkPolicies()

      expect(() => policies.attach(wdk, 'etherium')).toThrow(PolicyConfigurationError)
      expect(() => policies.attach(wdk, 'etherium')).toThrow("attach: no wallet registered with identifier 'etherium'.")
    })

    test('should attach none of the wallets if one of them is not registered', async () => {
      const registerMiddlewareSpy = jest.spyOn(wdk, 'registerMiddleware')

      const policies = new WdkPolicies()

      expect(() => policies.attach(wdk, 'ethereum', 'etherium')).toThrow(PolicyConfigurationError)
      expect(registerMiddlewareSpy).not.toHaveBeenCalled()
      expect(() => policies.register(SMALL_SENDS)).toThrow("registerPolicy: no wallet registered with identifier 'ethereum'.")
    })

    test('should throw if a wallet was disposed from the wdk', () => {
      wdk.dispose(['ton'])

      expect(() => new WdkPolicies().attach(wdk, 'ton')).toThrow("attach: no wallet registered with identifier 'ton'.")
    })
  })

  describe('register', () => {
    test('should throw if a policy binds to a wallet that was never attached', () => {
      const policies = new WdkPolicies().attach(wdk, 'ethereum')

      expect(() => policies.register({ ...SMALL_SENDS, wallet: 'ton' })).toThrow(PolicyConfigurationError)
      expect(() => policies.register({ ...SMALL_SENDS, wallet: 'ton' })).toThrow("registerPolicy: no wallet registered with identifier 'ton'.")
    })

    test.each([
      ['policy', { ...SMALL_SENDS, wallet: undefined, wallets: ['ethereum'] }, undefined, "Policy 'small-sends': Unrecognized key: \"wallets\""],
      ['rule', { ...SMALL_SENDS, rules: [{ ...SMALL_SENDS.rules[0], extraFlag: true }] }, undefined, "Rule 'up to 100' in policy 'small-sends': Unrecognized key: \"extraFlag\""],
      ['options bag', SMALL_SENDS, { unknownOption: 1 }, 'registerPolicy options: Unrecognized key: "unknownOption"']
    ])('should throw if the %s has an unrecognized key', (_, policy, options, message) => {
      const policies = new WdkPolicies().attach(wdk, 'ethereum')

      expect(() => policies.register(policy, options)).toThrow(PolicyConfigurationError)
      expect(() => policies.register(policy, options)).toThrow(message)
    })
  })

  describe('getExclusions', () => {
    test('should return the default exclusions followed by the configured ones', () => {
      const policies = new WdkPolicies({ policyExclusions: ['syncWalletBalance'] })

      const exclusions = policies.getExclusions()

      expect(exclusions).toEqual([...DEFAULT_POLICY_EXCLUSIONS, 'syncWalletBalance'])
    })
  })

  describe('dispose', () => {
    test('should forget the policies of the given wallets', async () => {
      const policies = new WdkPolicies().attach(wdk, 'ethereum').register(SMALL_SENDS)

      policies.dispose(['ethereum'])

      const account = await wdk.getAccount('ethereum', 0)

      const result = await account.sendTransaction({ to: RECIPIENT, value: 500n })

      expect(sendTransactionMock).toHaveBeenCalledWith({ to: RECIPIENT, value: 500n })
      expect(result).toEqual({ hash: DUMMY_TX_HASH })
    })

    test('should forget every policy when no wallets are given', async () => {
      const policies = new WdkPolicies().attach(wdk, 'ethereum').register({ ...SMALL_SENDS, wallet: undefined })

      policies.dispose()

      const account = await wdk.getAccount('ethereum', 0)

      const result = await account.sendTransaction({ to: RECIPIENT, value: 500n })

      expect(sendTransactionMock).toHaveBeenCalledWith({ to: RECIPIENT, value: 500n })
      expect(result).toEqual({ hash: DUMMY_TX_HASH })
    })
  })
})
