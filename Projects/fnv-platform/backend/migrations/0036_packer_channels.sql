-- Which channels a packer works.
--
-- Packing work has always been dealt out purely by weight: biggest line to the
-- lightest packer, over every packer on shift. Channel was carried on the line
-- only so the label could print, and played no part in who packed what.
--
-- The client's team does not work that way. A packer handles Blinkit, or
-- Flipkart, and setting that up meant picking a channel and a store on every
-- line of a hand-built work order — which is the "lengthy and unnecessary"
-- process they asked us to remove. The channel is a property of the PERSON, not
-- of each line they happen to be given.
--
-- So it is recorded here, once, and generation deals each line only among the
-- packers who work its channel — still balancing on quantity within that pool,
-- because the original reason for that (forty lines of coriander is not forty
-- of watermelon) has not changed.
--
-- Two rules that the table shape alone will not tell you:
--
--   * An UNCONFIGURED estate behaves exactly as before. If no packer anywhere
--     has a channel, generation deals to everyone as it always did. Otherwise
--     shipping this would refuse to generate anything until somebody had filled
--     in a screen they had never seen, on a morning when the vans are waiting.
--
--   * Once ANY packer has channels, a channel with demand and NO packer stops
--     the whole generation, naming it. The alternative — quietly packing what
--     it can — means a marketplace's orders are simply never packed, and the
--     first anyone hears of it is the marketplace. There is no message on a
--     screen that beats not having the problem.

CREATE TABLE packer_channels (
    tenant_id  UUID NOT NULL REFERENCES tenants(id),
    user_id    UUID NOT NULL,
    channel_id UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_by UUID,
    PRIMARY KEY (tenant_id, user_id, channel_id),
    FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, channel_id) REFERENCES channels (tenant_id, id) ON DELETE CASCADE
);

-- Generation asks "who works this channel?" once per channel with demand.
CREATE INDEX packer_channels_channel ON packer_channels (tenant_id, channel_id);

ALTER TABLE packer_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE packer_channels FORCE ROW LEVEL SECURITY;
CREATE POLICY packer_channels_tenant_isolation ON packer_channels
    USING (tenant_id = current_tenant() OR is_platform_op())
    WITH CHECK (tenant_id = current_tenant() OR is_platform_op());
