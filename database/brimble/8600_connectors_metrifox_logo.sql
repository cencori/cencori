-- Metrifox's own icon is a black mark on transparent, unseen on a dark row: its mark on a white
-- tile instead, served by Cencori (public/connectors/metrifox.png).
update public.connectors set logo_url = 'https://cencori.com/connectors/metrifox.png' where slug = 'metrifox';
